/**
 * PDXScript GUI file parser for Paradox Interactive games.
 * Parses .gui files and .gfx sprite definition files.
 *
 * Pure TypeScript (no vscode/fs/path/Node/DOM); shared by the VS Code Host and
 * the browser client. Host logging flows through setGuiParserDebugSink.
 */

// ─── Data Types ─────────────────────────────────────────────────────────────
import { evaluateMathExpression } from './exprEval';
import { TokenType, Token, tokenize } from './pdxTokenizer';
import type { GuiElement, GuiResolutionRule, GuiResolutionRuleOverrides } from './guiPreview';
export type { GuiElement, GuiResolutionRule, GuiResolutionRuleOverrides } from './guiPreview';

/** Optional Host-supplied debug sink; the shared parser stays environment-neutral. */
export interface GuiParserDebugSink {
    debug?: (source: string, message: string, error?: unknown) => void;
}
let _debugSink: GuiParserDebugSink | undefined;
export function setGuiParserDebugSink(sink: GuiParserDebugSink | undefined): void {
    _debugSink = sink;
}
function debugLog(source: string, message: string, error?: unknown): void {
    try {
        _debugSink?.debug?.(source, message, error);
    } catch {
        // Host debug sinks are advisory; never let logging break parsing.
    }
}



export interface SpriteInfo {
    name: string;
    texturefile: string;
    /** 独立的 `masking_texture` 路径（与主贴图分离，支持 spriteType 与 portraitType 的 alpha 遮罩） */
    masking_texture?: string;
    /** `portraitType` 的 `type` 字段（room / empty_room / character_without_room / planet / character） */
    portrait_type?: string;
    noOfFrames?: number;
    spriteDefType?: string;
    borderSize?: { x: number; y: number };
    sprite_sheet_sprite_type?: string;
    default_frame?: number;
    /** 进度条双层贴图/颜色与饼图尺寸信息 */
    texturefile1?: string;
    texturefile2?: string;
    pieSize?: number;
    horizontal?: boolean;
}

/** 对齐原版 `gfx/portraits/portraits/00_portraits_main.txt` 的 `portraitType` 渲染目标默认尺寸 */
export function getPortraitDefaultSize(portraitKind?: string): { width: number; height: number } | undefined {
    const kind = (portraitKind ?? '').trim().toLowerCase();
    if (!kind) return undefined;
    if (kind === 'room' || kind === 'empty_room' || kind === 'character_without_room') {
        return { width: 952, height: 340 };
    }
    if (kind === 'planet' || kind === 'planet_character') {
        return { width: 784, height: 392 };
    }
    if (kind === 'character') {
        return { width: 380, height: 304 };
    }
    return undefined;
}


// ─── Parser ─────────────────────────────────────────────────────────────────

export interface PdxNode {
    key: string;
    line: number;
    endLine?: number;  // line of closing brace for block nodes
    value?: string | number;
    children?: PdxNode[];
}

export class PdxTokenParser {
    private tokens: Token[];
    private pos: number;
    private variables: Map<string, number | string>;
    private preservePercent: boolean;
    private logErrors: boolean;

    constructor(
        tokens: Token[],
        parentVars?: Map<string, number | string>,
        options?: { preservePercent?: boolean; logErrors?: boolean },
    ) {
        this.tokens = tokens;
        this.pos = 0;
        this.variables = new Map(parentVars ?? []);
        this.preservePercent = options?.preservePercent ?? true;
        this.logErrors = options?.logErrors ?? true;
    }

    getVariables(): Map<string, number | string> {
        return this.variables;
    }

    private peek(): Token {
        return this.tokens[this.pos] ?? { type: TokenType.EOF, value: '', line: 0, startOffset: 0, endOffset: 0 };
    }

    private advance(): Token {
         
        return this.tokens[this.pos++]!;
    }

    parse(): PdxNode[] {
        const nodes: PdxNode[] = [];
        while (this.peek().type !== TokenType.EOF) {
            const node = this.parseStatement();
            if (node) nodes.push(node);
        }
        return nodes;
    }

    parseBlock(): { nodes: PdxNode[]; endLine: number } {
        const nodes: PdxNode[] = [];
        while (this.peek().type !== TokenType.RBrace && this.peek().type !== TokenType.EOF) {
            const node = this.parseStatement();
            if (node) nodes.push(node);
        }
        const endLine = this.peek().line;
        if (this.peek().type === TokenType.RBrace) this.advance();
        return { nodes, endLine };
    }

    private parseStatement(): PdxNode | null {
        const keyToken = this.advance();
        if (keyToken.type === TokenType.EOF) return null;

        // Variable definition: @VAR = value（支持 @[ expr ] 表达式求值）
        if (keyToken.value.startsWith('@') && this.peek().type === TokenType.Equals) {
            this.advance(); // skip =
            const valToken = this.advance();
            if (valToken.value.startsWith('@[')) {
                const evaluated = this.evaluateExpression(valToken.value);
                this.variables.set(keyToken.value, evaluated);
                return null;
            }
            const numVal = parseFloat(valToken.value);
            if (!isNaN(numVal) && valToken.type !== TokenType.String) {
                this.variables.set(keyToken.value, numVal);
            } else {
                this.variables.set(keyToken.value, valToken.value);
            }
            return null;
        }

        // key = value or key = { ... }
        if (this.peek().type === TokenType.Equals) {
            this.advance(); // skip =
            if (this.peek().type === TokenType.LBrace) {
                this.advance(); // skip {
                const block = this.parseBlock();
                return { key: keyToken.value, line: keyToken.line, endLine: block.endLine, children: block.nodes };
            } else {
                const valToken = this.advance();
                const resolved = this.resolveValue(valToken);
                return { key: keyToken.value, line: keyToken.line, value: resolved };
            }
        }

        // Bare identifier/value
        const resolved = this.resolveValue(keyToken);
        return { key: String(resolved), line: keyToken.line };
    }

    private resolveValue(token: Token): string | number {
        if (token.type === TokenType.Number) {
            // Preserve percentage values as strings (e.g. "100%") for size parsing
            if (this.preservePercent && token.value.endsWith('%')) {
                return token.value;
            }
            return parseFloat(token.value);
        }
        if (token.value.startsWith('@[')) {
            return this.evaluateExpression(token.value);
        }
        if (token.value.startsWith('@')) {
            const v = this.variables.get(token.value);
            if (v !== undefined) {
                // Return as number if possible
                const nv = typeof v === 'string' ? parseFloat(v) : v;
                return !isNaN(nv as number) ? nv : v;
            }
        }
        return token.value;
    }

    private evaluateExpression(expr: string): string | number {
        // Strip out @[ and ]
        let inner = expr.slice(2, -1).trim();
        // Replace variables with their values
        const vars = Array.from(this.variables.entries()).sort((a, b) => b[0].length - a[0].length);
        for (const [k, v] of vars) {
            // Variable key in definition always has @ prepended (e.g., '@foo').
            // Inside expressions, it can be '@foo' or just 'foo'.
            const rawKey = k.startsWith('@') ? k.substring(1) : k;

            // 1. Exact string match for '@foo'
            inner = inner.split(k).join(String(v));
            // 2. Word boundary match for 'foo'（转义正则特殊字符防止报错）
            const escaped = rawKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(`\\b${escaped}\\b`, 'g');
            inner = inner.replace(regex, String(v));
        }
        
        try {
            const result = evaluateMathExpression(inner);
            if (result !== undefined) {
                return result;
            } else if (this.logErrors) {
                debugLog('GuiParser', `Expression evaluation failed or contains unresolved variables: ${inner}`);
            }
        } catch (e) {
            if (this.logErrors) {
                debugLog('GuiParser', `Expression evaluation threw: ${inner}`, e);
            }
            return expr;
        }
        return expr; // Unresolved or non-math expr
    }
}

// ─── GUI Element Builder ────────────────────────────────────────────────────

const GUI_ELEMENT_TYPES = new Set([
    'containerWindowType', 'buttonType', 'effectButtonType', 'guiButtonType',
    'iconType', 'instantTextBoxType', 'textboxType', 'editBoxType',
    'smoothListboxType', 'listBoxType', 'listboxType',
    'scrollbarType', 'extendedScrollbarType', 'scrollAreaType',
    'checkboxType', 'checkBoxType', 'spinnerType',
    'OverlappingElementsBoxType', 'overlappingElementsBoxType',
    'positionType', 'browserType', 'gridBoxType', 'windowType',
    'dropDownBoxType', 'expandButton', 'expandedWindow',
    'track', 'slider', 'decreaseButton', 'increaseButton',
    // Case-insensitive aliases found in real game/mod files
    'ButtonType', 'IconType', 'ContainerWindowType',
]);

/** Normalize a GUI element type key to its canonical form */
function normalizeTypeKey(key: string): string {
    const lower = key.toLowerCase();
    const TYPE_MAP: Record<string, string> = {
        'buttontype': 'buttonType',
        'icontype': 'iconType',
        'containerwindowtype': 'containerWindowType',
        'effectbuttontype': 'effectButtonType',
        'guibuttontype': 'guiButtonType',
        'instanttextboxtype': 'instantTextBoxType',
        'textboxtype': 'textboxType',
        'editboxtype': 'editBoxType',
        'smoothlistboxtype': 'smoothListboxType',
        'listboxtype': 'listBoxType',
        'scrollbartype': 'scrollbarType',
        'extendedscrollbartype': 'extendedScrollbarType',
        'scrollareatype': 'scrollAreaType',
        'checkboxtype': 'checkboxType',
        'spinnertype': 'spinnerType',
        'overlappingelementsboxtype': 'OverlappingElementsBoxType',
        'positiontype': 'positionType',
        'browsertype': 'browserType',
        'gridboxtype': 'gridBoxType',
        'windowtype': 'windowType',
        'dropdownboxtype': 'dropDownBoxType',
    };
    return TYPE_MAP[lower] ?? key;
}

/** 按引擎 CReader 顺序语义采用后写覆盖先写（last-write-wins）查找最后一个数值属性 */
function numProp(nodes: PdxNode[], key: string): number | undefined {
    const lower = key.toLowerCase();
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]!;
        if (n.key.toLowerCase() === lower && typeof n.value === 'number') {
            return n.value;
        }
    }
    return undefined;
}

/** 按引擎 CReader 顺序语义采用后写覆盖先写（last-write-wins）查找最后一个标量属性 */
function strProp(nodes: PdxNode[], key: string): string | undefined {
    const lower = key.toLowerCase();
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]!;
        if (n.key.toLowerCase() === lower && n.value !== undefined) {
            return String(n.value);
        }
    }
    return undefined;
}

/** 按引擎顺序返回最后一个指定块节点（后写覆盖先写） */
function findLastBlock(nodes: PdxNode[], lowerKey: string): PdxNode | undefined {
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]!;
        if (n.key.toLowerCase() === lowerKey && n.children) return n;
    }
    return undefined;
}

/** 按引擎顺序解析最后一个精灵引用属性（quadTextureSprite 与 spriteType 写入同一精灵槽位，后者覆写前者） */
function getLastSpriteRef(nodes: PdxNode[]): { spriteKey: string; spriteAttr: 'spriteType' | 'quadTextureSprite' } | undefined {
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]!;
        if (n.value === undefined || n.children) continue;
        const lower = n.key.toLowerCase();
        if (lower === 'quadtexturesprite') {
            return { spriteKey: String(n.value), spriteAttr: 'quadTextureSprite' };
        }
        if (lower === 'spritetype') {
            return { spriteKey: String(n.value), spriteAttr: 'spriteType' };
        }
    }
    return undefined;
}

function parseNumOrPercent(nodes: PdxNode[], key: string): { value: number; isPercent: boolean } | undefined {
    const rawStr = strProp(nodes, key);
    const num = numProp(nodes, key);
    if (rawStr !== undefined && rawStr.trim().endsWith('%')) {
        const parsed = parseFloat(rawStr);
        return { value: Number.isFinite(parsed) ? parsed : 0, isPercent: true };
    }
    if (num !== undefined) return { value: num, isPercent: false };
    return undefined;
}

function getPos(nodes: PdxNode[]): { x: number; y: number; percentX?: boolean; percentY?: boolean } {
    const p = findLastBlock(nodes, 'position');
    if (!p?.children) return { x: 0, y: 0 };
    const px = parseNumOrPercent(p.children, 'x');
    const py = parseNumOrPercent(p.children, 'y');
    return {
        x: px?.value ?? 0,
        y: py?.value ?? 0,
        ...(px?.isPercent ? { percentX: true } : {}),
        ...(py?.isPercent ? { percentY: true } : {}),
    };
}

function getSize(nodes: PdxNode[]): { width: number; height: number; explicit: boolean; usesWidthHeight: boolean; percentW: boolean; percentH: boolean } {
    const s = findLastBlock(nodes, 'size');
    if (!s?.children) return { width: 0, height: 0, explicit: false, usesWidthHeight: false, percentW: false, percentH: false };
    const wProp = parseNumOrPercent(s.children, 'width');
    const hProp = parseNumOrPercent(s.children, 'height');
    const hasWidth = wProp !== undefined;
    const hasHeight = hProp !== undefined;

    // 兼容 width/height 与 x/y 写法，并保留百分比标志（含 %% 结尾）
    let percentW = wProp?.isPercent ?? false;
    let percentH = hProp?.isPercent ?? false;
    let w = wProp?.value ?? 0;
    let h = hProp?.value ?? 0;

    if (wProp === undefined) {
        const xProp = parseNumOrPercent(s.children, 'x');
        if (xProp) { w = xProp.value; percentW = xProp.isPercent; }
    }
    if (hProp === undefined) {
        const yProp = parseNumOrPercent(s.children, 'y');
        if (yProp) { h = yProp.value; percentH = yProp.isPercent; }
    }

    return { width: w, height: h, explicit: true, usesWidthHeight: hasWidth || hasHeight, percentW, percentH };
}

function getMargin(nodes: PdxNode[]): {
    margin?: { top: number; bottom: number; left: number; right: number };
    marginPercent?: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean };
} {
    const m = findLastBlock(nodes, 'margin');
    if (!m?.children) return {};
    const top = parseNumOrPercent(m.children, 'top');
    const bottom = parseNumOrPercent(m.children, 'bottom');
    const left = parseNumOrPercent(m.children, 'left');
    const right = parseNumOrPercent(m.children, 'right');
    const tv = top?.value ?? 0;
    const bv = bottom?.value ?? 0;
    const lv = left?.value ?? 0;
    const rv = right?.value ?? 0;
    if (tv === 0 && bv === 0 && lv === 0 && rv === 0) return {};
    const marginPercent: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean } = {};
    if (top?.isPercent) marginPercent.top = true;
    if (bottom?.isPercent) marginPercent.bottom = true;
    if (left?.isPercent) marginPercent.left = true;
    if (right?.isPercent) marginPercent.right = true;
    return {
        margin: { top: tv, bottom: bv, left: lv, right: rv },
        ...(Object.keys(marginPercent).length > 0 ? { marginPercent } : {}),
    };
}

function getTextBorderSize(nodes: PdxNode[]): { x: number; y: number } | undefined {
    const b = findLastBlock(nodes, 'bordersize');
    if (!b?.children) return undefined;
    const bx = numProp(b.children, 'x') ?? 0;
    const by = numProp(b.children, 'y') ?? 0;
    if (bx === 0 && by === 0) return undefined;
    return { x: bx, y: by };
}

function getSlotSize(nodes: PdxNode[]): { width: number; height: number } | undefined {
    const s = findLastBlock(nodes, 'slotsize');
    if (!s?.children) return undefined;
    const w = numProp(s.children, 'width') ?? numProp(s.children, 'x') ?? 0;
    const h = numProp(s.children, 'height') ?? numProp(s.children, 'y') ?? 0;
    return { width: w, height: h };
}

/** 将普通属性名归一为引擎槽位键，用于判定 `if_*` 后方的普通属性是否覆写了条件块赋值 */
function canonicalOverrideSlot(node: PdxNode): string | undefined {
    const lower = node.key.toLowerCase();
    if (lower === 'if_resolution' || lower === 'if_scaled_resolution') return undefined;
    if (lower === 'spritetype' || lower === 'quadtexturesprite') return node.children ? undefined : 'sprite';
    if (node.children) {
        if (lower === 'position' || lower === 'size' || lower === 'margin' || lower === 'bordersize' || lower === 'slotsize') {
            return lower;
        }
        return undefined;
    }
    if (node.value === undefined) return undefined;
    const SCALAR_SLOTS = new Set([
        'orientation', 'origo', 'scale', 'rotation', 'alpha', 'spacing',
        'maxwidth', 'maxheight', 'frame', 'format', 'font', 'text',
        'centerposition', 'clipping', 'alwaystransparent',
    ]);
    return SCALAR_SLOTS.has(lower) ? lower : undefined;
}

/**
 * 解析控件内 `if_resolution` / `if_scaled_resolution` 条件块
 * （严格对齐 4.6 源码 `CResolutionCondition::ReadMember` 逐行顺序覆写语义：
 * 若某条件块后方存在同名普通属性，则条件块内该字段在引擎中必然被后续普通属性覆写失效，
 * 此处将其从 `overrides` 剔除并记录于 `shadowedKeys`）。
 */
function extractResolutionRules(nodes: PdxNode[], spriteIndex: Map<string, SpriteInfo>): GuiResolutionRule[] | undefined {
    const rules: GuiResolutionRule[] = [];
    for (let idx = 0; idx < nodes.length; idx++) {
        const node = nodes[idx]!;
        const keyLower = node.key.toLowerCase();
        if ((keyLower !== 'if_resolution' && keyLower !== 'if_scaled_resolution') || !node.children) continue;

        // 收集该条件块之后出现的所有无条件普通属性槽位
        const laterPlainSlots = new Set<string>();
        for (let j = idx + 1; j < nodes.length; j++) {
            const slot = canonicalOverrideSlot(nodes[j]!);
            if (slot) laterPlainSlots.add(slot);
        }

        const kind: 'resolution' | 'scaled' = keyLower === 'if_scaled_resolution' ? 'scaled' : 'resolution';
        const rule: GuiResolutionRule = { kind, overrides: {} };
        const ov: GuiResolutionRuleOverrides = rule.overrides;
        const shadowed: string[] = [];
        const recordOrKeep = (slot: string, apply: () => void): void => {
            if (laterPlainSlots.has(slot)) {
                shadowed.push(slot);
            } else {
                apply();
            }
        };

        const bodyNodes: PdxNode[] = [];
        for (const child of node.children) {
            const ck = child.key.toLowerCase();
            if (ck === 'min_width' && typeof child.value === 'number') rule.minWidth = child.value;
            else if (ck === 'max_width' && typeof child.value === 'number') rule.maxWidth = child.value;
            else if (ck === 'min_height' && typeof child.value === 'number') rule.minHeight = child.value;
            else if (ck === 'max_height' && typeof child.value === 'number') rule.maxHeight = child.value;
            else bodyNodes.push(child);
        }

        if (findLastBlock(bodyNodes, 'position')) {
            recordOrKeep('position', () => { ov.position = getPos(bodyNodes); });
        }
        if (findLastBlock(bodyNodes, 'size')) {
            recordOrKeep('size', () => {
                const sz = getSize(bodyNodes);
                ov.size = {
                    width: sz.width,
                    height: sz.height,
                    explicit: sz.explicit,
                    usesWidthHeight: sz.usesWidthHeight,
                    percentW: sz.percentW || undefined,
                    percentH: sz.percentH || undefined,
                };
            });
        }
        if (findLastBlock(bodyNodes, 'margin')) {
            recordOrKeep('margin', () => {
                const mg = getMargin(bodyNodes);
                if (mg.margin) ov.margin = mg.margin;
                if (mg.marginPercent) ov.marginPercent = mg.marginPercent;
            });
        }
        const tbs = getTextBorderSize(bodyNodes);
        if (tbs) recordOrKeep('bordersize', () => { ov.textBorderSize = tbs; });
        const ss = getSlotSize(bodyNodes);
        if (ss) recordOrKeep('slotsize', () => { ov.slotSize = ss; });

        const orient = strProp(bodyNodes, 'orientation');
        if (orient !== undefined) recordOrKeep('orientation', () => { ov.orientation = orient; });
        const origo = strProp(bodyNodes, 'origo');
        if (origo !== undefined) recordOrKeep('origo', () => { ov.origo = origo; });
        const scale = numProp(bodyNodes, 'scale');
        if (scale !== undefined) recordOrKeep('scale', () => { ov.scale = scale; });
        const rotation = numProp(bodyNodes, 'rotation');
        if (rotation !== undefined) recordOrKeep('rotation', () => { ov.rotation = rotation; });
        const alpha = numProp(bodyNodes, 'alpha');
        if (alpha !== undefined) recordOrKeep('alpha', () => { ov.alpha = alpha; });
        const spacing = numProp(bodyNodes, 'spacing');
        if (spacing !== undefined) recordOrKeep('spacing', () => { ov.spacing = spacing; });
        const maxWidth = numProp(bodyNodes, 'maxWidth');
        if (maxWidth !== undefined) recordOrKeep('maxwidth', () => { ov.maxWidth = maxWidth; });
        const maxHeight = numProp(bodyNodes, 'maxHeight');
        if (maxHeight !== undefined) recordOrKeep('maxheight', () => { ov.maxHeight = maxHeight; });
        const frame = numProp(bodyNodes, 'frame');
        if (frame !== undefined) recordOrKeep('frame', () => { ov.frame = frame; });
        const fmt = strProp(bodyNodes, 'format');
        if (fmt !== undefined) recordOrKeep('format', () => { ov.format = fmt; });
        const font = strProp(bodyNodes, 'font');
        if (font !== undefined) recordOrKeep('font', () => { ov.font = font; });
        const text = strProp(bodyNodes, 'text');
        if (text !== undefined) recordOrKeep('text', () => { ov.text = text; });
        const cp = strProp(bodyNodes, 'centerPosition');
        if (cp !== undefined) recordOrKeep('centerposition', () => { ov.centerPosition = cp === 'yes'; });
        const clip = strProp(bodyNodes, 'clipping');
        if (clip !== undefined) recordOrKeep('clipping', () => { ov.clipping = clip === 'yes'; });
        const at = strProp(bodyNodes, 'alwaysTransparent');
        if (at !== undefined) recordOrKeep('alwaystransparent', () => { ov.alwaysTransparent = at === 'yes'; });

        const spriteRef = getLastSpriteRef(bodyNodes);
        if (spriteRef) {
            recordOrKeep('sprite', () => {
                const info = spriteIndex.get(spriteRef.spriteKey);
                ov.spriteKey = spriteRef.spriteKey;
                ov.spriteAttr = spriteRef.spriteAttr;
                if (info) {
                    ov.spriteTexture = info.texturefile || undefined;
                    ov.maskingTexture = info.masking_texture;
                    ov.portraitKind = info.portrait_type;
                    ov.spriteDefType = info.spriteDefType;
                    ov.noOfFrames = info.noOfFrames;
                    ov.borderSize = info.borderSize;
                    if (info.horizontal !== undefined) ov.horizontal = info.horizontal;
                    if (ov.frame === undefined && info.default_frame !== undefined) ov.frame = info.default_frame;
                    if (!info.texturefile && info.spriteDefType === 'portraitType') {
                        const pSize = getPortraitDefaultSize(info.portrait_type);
                        if (pSize) {
                            ov.textureWidth = pSize.width;
                            ov.textureHeight = pSize.height;
                        }
                    }
                }
            });
        }
        if (shadowed.length > 0) {
            rule.shadowedKeys = shadowed;
        }
        rules.push(rule);
    }
    return rules.length > 0 ? rules : undefined;
}

function buildElement(type: string, nodes: PdxNode[], line: number, endLine: number, spriteIndex: Map<string, SpriteInfo>): GuiElement {
    // Normalize the type to canonical form
    const normalizedType = normalizeTypeKey(type);

    const name = strProp(nodes, 'name') ?? '';
    const posResult = getPos(nodes);
    const position = { x: posResult.x, y: posResult.y };
    const positionPercentX = posResult.percentX;
    const positionPercentY = posResult.percentY;
    const sizeResult = getSize(nodes);
    const size = { width: sizeResult.width, height: sizeResult.height };
    // Only mark as explicitly sized (for hiding 0x0) when using width/height format
    const sizeExplicit = sizeResult.explicit;
    const sizeUsesXY = sizeResult.explicit && !sizeResult.usesWidthHeight;
    const percentWidth = sizeResult.percentW || undefined;
    const percentHeight = sizeResult.percentH || undefined;
    const orientation = strProp(nodes, 'orientation') ?? strProp(nodes, 'Orientation');
    const origo = strProp(nodes, 'origo');
    const alwaysTransparentStr = strProp(nodes, 'alwaystransparent') ?? strProp(nodes, 'alwaysTransparent');
    const alwaysTransparent = alwaysTransparentStr === 'yes';
    const clippingStr = strProp(nodes, 'clipping');
    const clipping = clippingStr === 'yes';

    // Margin support（支持百分比留白）
    const { margin, marginPercent } = getMargin(nodes);
    // `.gui` 控件级文本内边距（与 `.gfx` 九宫格 borderSize 区分）
    const textBorderSize = getTextBorderSize(nodes);

    // Spacing for OverlappingElementsBoxType and lists
    const spacingVal = numProp(nodes, 'spacing');
    const spacing = spacingVal !== undefined ? spacingVal : undefined;

    // SlotSize for gridBoxType
    const slotSize = getSlotSize(nodes);
    // 分辨率条件覆写规则（if_resolution / if_scaled_resolution）
    const resolutionRules = extractResolutionRules(nodes, spriteIndex);

    // Sprite reference — 按引擎 CReader 顺序取最后一个精灵引用，同时保留独立 masking_texture 与 portraitType 默认尺寸
    const spriteRef = getLastSpriteRef(nodes);
    const spriteKey = spriteRef?.spriteKey;
    const spriteAttr = spriteRef?.spriteAttr;
    const spriteInfo = spriteKey ? spriteIndex.get(spriteKey) : undefined;
    const spriteTexture = spriteInfo?.texturefile || undefined;
    const maskingTexture = spriteInfo?.masking_texture;
    const portraitKind = spriteInfo?.portrait_type;
    const spriteDefType = spriteInfo?.spriteDefType;
    const noOfFrames = spriteInfo?.noOfFrames;
    const portraitDefaultSize = !spriteTexture && spriteDefType === 'portraitType'
        ? getPortraitDefaultSize(portraitKind)
        : undefined;

    // 控件未显式指定 frame 时回退使用精灵定义的 default_frame
    const frame = numProp(nodes, 'frame') ?? spriteInfo?.default_frame;

    const text = strProp(nodes, 'text');
    const font = strProp(nodes, 'font');
    const format = strProp(nodes, 'format');
    const maxWidth = numProp(nodes, 'maxWidth');
    const maxHeight = numProp(nodes, 'maxHeight');

    // Visual transform properties
    const scale = numProp(nodes, 'scale');
    const rotation = numProp(nodes, 'rotation');
    const alpha = numProp(nodes, 'alpha');
    const centerPositionStr = strProp(nodes, 'centerPosition');
    const centerPosition = centerPositionStr === 'yes';

    // Extra properties（保留 vertical_alignment、buttonText、text_color_code、mirror、verticalScrollbar/horizontalScrollbar、pieSize 等供预览器消费）
    const skipKeys = new Set([
        'name', 'position', 'size', 'orientation', 'Orientation', 'origo',
        'alwaystransparent', 'alwaysTransparent', 'clipping',
        'quadTextureSprite', 'spriteType', 'text', 'font', 'format',
        'maxWidth', 'maxHeight', 'background', 'backGround',
        'scale', 'rotation', 'alpha', 'centerPosition',
        'margin', 'spacing', 'slotSize', 'borderSize', 'bordersize',
        'if_resolution', 'if_scaled_resolution',
        ...GUI_ELEMENT_TYPES,
    ]);
    const properties: Record<string, unknown> = {};
    const propertyLines: Record<string, number> = {};
    for (const n of nodes) {
        // Build propertyLines for ALL known properties (not just extras)
        propertyLines[n.key] = n.line;
        if (!skipKeys.has(n.key) && n.value !== undefined && !n.children) {
            properties[n.key] = n.value;
        }
    }
    if (spriteInfo?.pieSize !== undefined && properties['pieSize'] === undefined) {
        properties['pieSize'] = spriteInfo.pieSize;
    }
    if (spriteInfo?.horizontal !== undefined && properties['horizontal'] === undefined) {
        properties['horizontal'] = spriteInfo.horizontal;
    }
    // Also record compound property lines (position, size, borderSize blocks)
    const posNode = findLastBlock(nodes, 'position');
    if (posNode) propertyLines['position'] = posNode.line;
    const sizeNode = findLastBlock(nodes, 'size');
    if (sizeNode) propertyLines['size'] = sizeNode.line;
    const bsNode = findLastBlock(nodes, 'bordersize');
    if (bsNode) propertyLines['borderSize'] = bsNode.line;

    // Children
    const children: GuiElement[] = [];

    // Background pseudo-element first (so it renders behind)
    // Case-insensitive: support both "background" and "backGround"
    for (const n of nodes) {
        if ((n.key === 'background' || n.key === 'backGround') && n.children) {
            const bgSpriteRef = getLastSpriteRef(n.children);
            const bgSprite = bgSpriteRef?.spriteKey;
            const bgSpriteInfo = bgSprite ? spriteIndex.get(bgSprite) : undefined;
            const bgFrame = numProp(n.children, 'frame') ?? bgSpriteInfo?.default_frame;
            const bgPosResult = getPos(n.children);
            const bgPos = { x: bgPosResult.x, y: bgPosResult.y };
            const bgResRules = extractResolutionRules(n.children, spriteIndex);
            children.push({
                type: 'background',
                name: strProp(n.children, 'name') ?? 'bg',
                position: bgPos,
                ...(bgPosResult.percentX ? { positionPercentX: true } : {}),
                ...(bgPosResult.percentY ? { positionPercentY: true } : {}),
                size: { width: 0, height: 0 }, // fill parent
                spriteKey: bgSprite,
                spriteAttr: bgSpriteRef?.spriteAttr,
                spriteTexture: bgSpriteInfo?.texturefile || undefined,
                ...(bgSpriteInfo?.masking_texture ? { maskingTexture: bgSpriteInfo.masking_texture } : {}),
                ...(bgSpriteInfo?.portrait_type ? { portraitKind: bgSpriteInfo.portrait_type } : {}),
                spriteDefType: bgSpriteInfo?.spriteDefType,
                noOfFrames: bgSpriteInfo?.noOfFrames,
                borderSize: bgSpriteInfo?.borderSize,
                frame: bgFrame,
                ...(bgResRules ? { resolutionRules: bgResRules } : {}),
                children: [],
                properties: bgSpriteInfo?.horizontal !== undefined ? { horizontal: bgSpriteInfo.horizontal } : {},
                line: n.line,
                endLine: n.endLine ?? n.line,
                propertyLines: {},
            });
        }
    }

    // Real child elements (with case-normalized type check)
    for (const n of nodes) {
        if (GUI_ELEMENT_TYPES.has(n.key) && n.children) {
            children.push(buildElement(n.key, n.children, n.line, n.endLine ?? n.line, spriteIndex));
        } else if (n.children && !['background', 'backGround', 'position', 'size', 'margin', 'slotSize', 'borderSize', 'bordersize', 'if_resolution', 'if_scaled_resolution'].includes(n.key)) {
            // Check if the key is a GUI element type with different casing
            const lowerKey = n.key.toLowerCase();
            if (['if_resolution', 'if_scaled_resolution', 'bordersize', 'margin', 'slotsize', 'position', 'size'].includes(lowerKey)) continue;
            const normalized = normalizeTypeKey(n.key);
            if (GUI_ELEMENT_TYPES.has(normalized) || normalized !== n.key) {
                children.push(buildElement(normalized, n.children, n.line, n.endLine ?? n.line, spriteIndex));
            }
        }
    }

    return {
        type: normalizedType, name, position,
        ...(positionPercentX ? { positionPercentX } : {}),
        ...(positionPercentY ? { positionPercentY } : {}),
        size, sizeExplicit, sizeUsesXY, percentWidth, percentHeight,
        orientation, origo, clipping, alwaysTransparent,
        spriteKey, spriteAttr, spriteTexture,
        ...(maskingTexture ? { maskingTexture } : {}),
        ...(portraitKind ? { portraitKind } : {}),
        ...(portraitDefaultSize ? { textureWidth: portraitDefaultSize.width, textureHeight: portraitDefaultSize.height } : {}),
        spriteDefType, noOfFrames, frame, text, font, format,
        maxWidth, maxHeight, scale, rotation, alpha, centerPosition,
        borderSize: spriteInfo?.borderSize,
        ...(textBorderSize ? { textBorderSize } : {}),
        margin,
        ...(marginPercent ? { marginPercent } : {}),
        spacing, slotSize,
        ...(resolutionRules ? { resolutionRules } : {}),
        children, properties, line, endLine, propertyLines,
    };
}

// ─── Public API ─────────────────────────────────────────────────────────────

export function parsePdx(content: string): PdxNode[] {
    const tokens = tokenize(content);
    const parser = new PdxTokenParser(tokens);
    return parser.parse();
}

export function parseGuiFile(content: string, spriteIndex: Map<string, SpriteInfo>): GuiElement[] {
    const tokens = tokenize(content);
    const parser = new PdxTokenParser(tokens);
    const rootNodes = parser.parse();

    const elements: GuiElement[] = [];

    for (const node of rootNodes) {
        if (node.key === 'guiTypes' && node.children) {
            for (const child of node.children) {
                const childNorm = normalizeTypeKey(child.key);
                if ((GUI_ELEMENT_TYPES.has(child.key) || GUI_ELEMENT_TYPES.has(childNorm)) && child.children) {
                    elements.push(buildElement(child.key, child.children, child.line, child.endLine ?? child.line, spriteIndex));
                }
            }
        } else if (GUI_ELEMENT_TYPES.has(node.key) && node.children) {
            elements.push(buildElement(node.key, node.children, node.line, node.endLine ?? node.line, spriteIndex));
        } else if (node.children) {
            const nodeNorm = normalizeTypeKey(node.key);
            if (GUI_ELEMENT_TYPES.has(nodeNorm)) {
                elements.push(buildElement(node.key, node.children, node.line, node.endLine ?? node.line, spriteIndex));
            }
        }
    }

    // 1. Extract templates like scrollbarType so they don't float freely and can be instanced
    const templates = new Map<string, GuiElement>();
    function extractTemplates(els: GuiElement[]) {
        for (let i = els.length - 1; i >= 0; i--) {
             
            const el = els[i]!;
            if (el.type === 'scrollbarType' || el.type === 'extendedScrollbarType') {
                templates.set(el.name, el);
                els.splice(i, 1);
            } else {
                extractTemplates(el.children);
            }
        }
    }
    extractTemplates(elements);

    // 2. Inject scrollbars into containers that use them（支持 scrollbarType / verticalScrollbar / horizontalScrollbar）
    function injectScrollbars(els: GuiElement[]) {
        for (const el of els) {
            const sbCandidates: Array<{ name: string; forceHorz?: boolean }> = [];
            const rawSbName = el.properties['scrollbartype'] ?? el.properties['scrollbarType'];
            if (rawSbName && typeof rawSbName === 'string') sbCandidates.push({ name: rawSbName });
            const rawVSb = el.properties['verticalScrollbar'] ?? el.properties['verticalscrollbar'];
            if (rawVSb && typeof rawVSb === 'string') sbCandidates.push({ name: rawVSb, forceHorz: false });
            const rawHSb = el.properties['horizontalScrollbar'] ?? el.properties['horizontalscrollbar'];
            if (rawHSb && typeof rawHSb === 'string') sbCandidates.push({ name: rawHSb, forceHorz: true });

            for (const cand of sbCandidates) {
                const sbName = cand.name.replace(/['"]/g, '');
                const tmpl = templates.get(sbName);
                if (tmpl) {
                    const sb: GuiElement = JSON.parse(JSON.stringify(tmpl));
                    const isHorz = cand.forceHorz ?? (sb.properties['horizontal'] === 'yes' || sb.properties['horizontal'] === 1);
                    if (isHorz) {
                        sb.position.y += el.size.height;
                        if (!sb.size.width) sb.size.width = el.size.width;
                    } else {
                        sb.position.x += el.size.width;
                        if (!sb.size.height) sb.size.height = el.size.height;
                    }
                    el.children.push(sb);
                } else {
                    const isHorz = cand.forceHorz ?? sbName.toLowerCase().includes('horizontal');
                    el.children.push({
                        type: 'scrollbarType',
                        name: `(scrollbar: ${sbName})`,
                        position: { x: isHorz ? 0 : el.size.width, y: isHorz ? el.size.height : 0 },
                        size: { width: isHorz ? el.size.width : 16, height: isHorz ? 16 : el.size.height },
                        children: [],
                        properties: {},
                        line: el.line,
                        endLine: el.line,
                        propertyLines: {},
                    });
                }
            }
            injectScrollbars(el.children);
        }
    }
    injectScrollbars(elements);

    // 3. Extract option-template containers (those with an 'option_button' child)
    // These are list-item templates used by listBoxType elements
    const optionTemplates: GuiElement[] = [];
    for (let i = elements.length - 1; i >= 0; i--) {
         
        const el = elements[i]!;
        if ((el.type === 'containerWindowType' || el.type === 'windowType')
            && el.children.some(c => c.name === 'option_button')) {
            optionTemplates.push(el);
            elements.splice(i, 1);
        }
    }

    // 4. Inject option templates into listBoxType / smoothListboxType elements（优先匹配名称含 option 的列表，避免误塞无关列表）
    if (optionTemplates.length > 0) {
        const listboxes: GuiElement[] = [];
        const collectListboxes = (els: GuiElement[]) => {
            for (const el of els) {
                if (el.type === 'listBoxType' || el.type === 'listboxType' || el.type === 'smoothListboxType') {
                    listboxes.push(el);
                }
                collectListboxes(el.children);
            }
        };
        collectListboxes(elements);
        const optionLists = listboxes.filter(l => l.name.toLowerCase().includes('option'));
        const targets = optionLists.length > 0 ? optionLists : (listboxes.length === 1 ? listboxes : []);
        const tmpl = optionTemplates[0];
        if (tmpl) {
            for (const el of targets) {
                const copy: GuiElement = JSON.parse(JSON.stringify(tmpl));
                copy.position = { x: 0, y: 0 };
                el.children.push(copy);
            }
        }
    }

    return elements;
}

export function parseGuiGfxFile(content: string): SpriteInfo[] {
    const tokens = tokenize(content);
    const parser = new PdxTokenParser(tokens);
    const rootNodes = parser.parse();
    const sprites: SpriteInfo[] = [];

    const SPRITE_DEF_CANONICAL: Record<string, string> = {
        spritetype: 'spriteType',
        corneredtilespritetype: 'corneredTileSpriteType',
        frameanimatedspritetype: 'frameAnimatedSpriteType',
        flagspritetype: 'flagSpriteType',
        textspritetype: 'textSpriteType',
        progressbartype: 'progressbartype',
        portraittype: 'portraitType',
        piecharttype: 'pieChartType',
    };

    function findSprites(nodes: PdxNode[]) {
        for (const node of nodes) {
            const canonical = SPRITE_DEF_CANONICAL[node.key.toLowerCase()];
            if (canonical && node.children) {
                const name = strProp(node.children, 'name');
                const texturefile1 = strProp(node.children, 'textureFile1');
                const texturefile2 = strProp(node.children, 'textureFile2');
                const masking_texture = strProp(node.children, 'masking_texture');
                const portrait_type = canonical === 'portraitType' ? strProp(node.children, 'type') : undefined;
                // 主贴图与 masking_texture 严格分离：不再把 portraitType 的遮罩贴图伪装为主贴图
                const texturefile = strProp(node.children, 'texturefile')
                    ?? texturefile2
                    ?? texturefile1;
                if (name) {
                    let borderSize: { x: number; y: number } | undefined;
                    const bsNode = findLastBlock(node.children, 'bordersize');
                    if (bsNode && bsNode.children) {
                        const bx = numProp(bsNode.children, 'x') ?? 0;
                        const by = numProp(bsNode.children, 'y') ?? 0;
                        if (bx > 0 || by > 0) borderSize = { x: bx, y: by };
                    }
                    const sprite_sheet_sprite_type = strProp(node.children, 'sprite_sheet_sprite_type');
                    const default_frame = numProp(node.children, 'default_frame');
                    const pieSize = canonical === 'pieChartType' ? numProp(node.children, 'size') : undefined;
                    const horzStr = strProp(node.children, 'horizontal');
                    const horizontal = horzStr ? horzStr.toLowerCase() !== 'no' : undefined;
                    sprites.push({
                        name,
                        texturefile: texturefile ?? '',
                        ...(masking_texture ? { masking_texture } : {}),
                        ...(portrait_type ? { portrait_type } : {}),
                        noOfFrames: numProp(node.children, 'noOfFrames'),
                        spriteDefType: canonical,
                        borderSize,
                        sprite_sheet_sprite_type,
                        default_frame,
                        texturefile1,
                        texturefile2,
                        pieSize,
                        horizontal,
                    });
                }
            }
            if (node.children) findSprites(node.children);
        }
    }
    findSprites(rootNodes);
    return sprites;
}

export function buildSpriteIndex(gfxContents: Array<{ path: string; content: string }>): Map<string, SpriteInfo> {
    const index = new Map<string, SpriteInfo>();
    for (const { content } of gfxContents) {
        for (const sprite of parseGuiGfxFile(content)) {
            index.set(sprite.name, sprite);
        }
    }
    return index;
}

// ─── PDX Serialization (for visual editor write-back) ───────────────────────

/** Format a position value for PDX script: `position = { x = 10 y = 20 }` */
export function serializePosition(x: number, y: number): string {
    return `position = { x = ${Math.round(x)} y = ${Math.round(y)} }`;
}

/** Format a size value for PDX script: `size = { width = 100 height = 50 }` */
export function serializeSize(w: number, h: number, useXY = false): string {
    if (useXY) return `size = { x = ${Math.round(w)} y = ${Math.round(h)} }`;
    return `size = { width = ${Math.round(w)} height = ${Math.round(h)} }`;
}

/** Format a simple key = value for PDX script */
export function serializeProperty(key: string, value: unknown): string {
    if (typeof value === 'number') {
        // Use integer if whole, else 3 decimal places
        return `${key} = ${Number.isInteger(value) ? value : value.toFixed(3)}`;
    }
    if (typeof value === 'boolean') {
        return `${key} = ${value ? 'yes' : 'no'}`;
    }
    // String: escape PDX quotes/backslashes and quote when whitespace or empty.
    const raw = String(value);
    const str = raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    if (/\s/.test(raw) || /["\\]/.test(raw) || str.length === 0) {
        return `${key} = "${str}"`;
    }
    return `${key} = ${str}`;
}

/** Build a full element block for inserting new elements */
export function serializeNewElement(type: string, name: string, x: number, y: number, w: number, h: number, indent: string): string {
    const containerTypes = new Set(['containerWindowType', 'windowType', 'scrollAreaType', 'dropDownBoxType', 'expandedWindow']);
    const lines = [
        `${indent}${type} = {`,
        `${indent}\tname = "${name}"`,
        `${indent}\t${serializePosition(x, y)}`,
    ];
    // Only container types use size; child controls use scale
    if (containerTypes.has(type)) {
        lines.push(`${indent}\t${serializeSize(w, h)}`);
    }
    lines.push(`${indent}}`);
    return lines.join('\n');
}
