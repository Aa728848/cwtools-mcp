/**
 * Tech Tree Parser — Parses Stellaris technology/*.txt files.
 *
 * 使用共享词法器 `tokenize` 做结构化顶层块遍历，避免正则/行级花括号计数导致的
 * 引号内花括号破坏块边界、以及子块（`weight_modifier` / `ai_weight` / `potential`）
 * 同名字段污染科技顶层属性（如误标 `isRare`）等问题。
 */
import { evaluateMathExpression } from './exprEval';
import { tokenize, TokenType, type Token } from './pdxTokenizer';

export type TechArea = 'physics' | 'society' | 'engineering' | 'unknown';

export interface TechNode {
    id: string;
    area: TechArea;
    tier: number;
    category: string;
    /** Resolved localisation for the research category, when available. */
    categoryLabel?: string;
    cost: number;
    weight: number;
    icon: string;
    iconUri?: string;
    /** localization key (usually same as id) */
    title: string;
    /** Resolved localisation description, when available. */
    description?: string;
    /** Weight = 0（且未显式声明 is_rare = no）或显式 is_rare = yes */
    isRare: boolean;
    isDangerous: boolean;
    isStartTech: boolean;
    /** 可重复科技标记（`levels = -1` 或 `levels > 1`）。 */
    isRepeatable?: boolean;
    /** 科技等级上限（例如 `-1` 表示无限重复科技）。 */
    levels?: number;
    /** 科技前置网关标识（如 `gateway = robotics`）。 */
    gateway?: string;
    file: string;
    line: number;
}

export interface TechEdge {
    /** prerequisite tech */
    source: string;
    /** tech that requires source */
    target: string;
}

export interface TechGraph {
    nodes: TechNode[];
    edges: TechEdge[];
}

export function applyTechLocalisation(
    nodes: TechNode[],
    resolveLocKey: (key: string) => string | undefined,
): void {
    for (const node of nodes) {
        const title = resolveLocKey(node.id);
        if (title) node.title = title;

        const description = resolveLocKey(`${node.id}_desc`);
        if (description) node.description = description;

        const categoryLabel = node.category ? resolveLocKey(node.category) : undefined;
        if (categoryLabel) node.categoryLabel = categoryLabel;
    }
}

// ─── Parser ──────────────────────────────────────────────────────────────────

function isAtomToken(token: Token | undefined): token is Token {
    return token?.type === TokenType.Identifier
        || token?.type === TokenType.String
        || token?.type === TokenType.Number;
}

function skipBalancedBlock(tokens: readonly Token[], openIndex: number): number {
    let depth = 0;
    let index = openIndex;
    while (index < tokens.length) {
        const tok = tokens[index]!;
        if (tok.type === TokenType.LBrace) depth++;
        else if (tok.type === TokenType.RBrace) {
            depth--;
            if (depth === 0) return index + 1;
        } else if (tok.type === TokenType.EOF) {
            return index;
        }
        index++;
    }
    return index;
}

/** 读取扁平 `{ item1 item2 ... }` 列表（跳过内部嵌套块与键值对键名）。 */
function readFlatList(tokens: readonly Token[], openIndex: number): { items: string[]; next: number } {
    const items: string[] = [];
    let index = openIndex + 1;
    while (index < tokens.length) {
        const tok = tokens[index]!;
        if (tok.type === TokenType.RBrace) return { items, next: index + 1 };
        if (tok.type === TokenType.EOF) return { items, next: index };
        if (tok.type === TokenType.LBrace) {
            index = skipBalancedBlock(tokens, index);
            continue;
        }
        const eq = tokens[index + 1];
        if (isAtomToken(tok) && (eq?.type === TokenType.Equals || eq?.type === TokenType.Operator)) {
            const rhs = tokens[index + 2];
            if (rhs?.type === TokenType.LBrace) index = skipBalancedBlock(tokens, index + 2);
            else index += 3;
            continue;
        }
        if (isAtomToken(tok)) {
            items.push(tok.value.trim());
        }
        index++;
    }
    return { items, next: index };
}

/** 同时以带 `@` 和不带 `@` 两种键名查表，兼容 `@[ @var + 1 ]` 与 `@[ var + 1 ]`。 */
function evalTechNumber(raw: string | undefined, scriptValues: ReadonlyMap<string, number>): number | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('@[')) {
        if (!trimmed.endsWith(']')) return undefined;
        // 将 `@foo` 归一成 `foo` 交给 NMathParser 求值
        const expr = trimmed.slice(2, -1).replace(/@([A-Za-z_][A-Za-z0-9_]*)/g, '$1');
        return evaluateMathExpression(expr, scriptValues);
    }
    if (trimmed.startsWith('@')) {
        return scriptValues.get(trimmed) ?? scriptValues.get(trimmed.slice(1));
    }
    const value = Number.parseFloat(trimmed);
    return Number.isFinite(value) ? value : undefined;
}

function parseBoolFlag(raw: string | undefined): boolean | undefined {
    if (!raw) return undefined;
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'yes' || normalized === 'true') return true;
    if (normalized === 'no' || normalized === 'false') return false;
    return undefined;
}

/**
 * Parse a single technology file and return all tech nodes + prerequisite edges.
 * 仅从科技块的直接顶层字段提取属性，子块（modifier / weight_modifier / ai_weight 等）一律跳过。
 */
export function parseTechFile(content: string, filePath: string): TechGraph {
    const nodes: TechNode[] = [];
    const edges: TechEdge[] = [];
    const tokens = tokenize(content);
    // 同时保存 `@name` 与 `name`，以便 `@var` 直接查找与 `@[ ... ]` 表达式求值共用
    const scriptValues = new Map<string, number>();

    let index = 0;
    while (index < tokens.length) {
        const tok = tokens[index]!;
        if (tok.type === TokenType.EOF) break;
        if (tok.type === TokenType.LBrace) {
            index = skipBalancedBlock(tokens, index);
            continue;
        }
        const eq = tokens[index + 1];
        const rhs = tokens[index + 2];
        if (!isAtomToken(tok) || eq?.type !== TokenType.Equals || !rhs) {
            index++;
            continue;
        }

        // 顶层脚本变量定义：支持数字、`@other` 与 `@[ expr ]`
        if (tok.value.startsWith('@') && rhs.type !== TokenType.LBrace) {
            const evaluated = evalTechNumber(rhs.value, scriptValues);
            if (evaluated !== undefined) {
                scriptValues.set(tok.value, evaluated);
                scriptValues.set(tok.value.slice(1), evaluated);
            }
            index += 3;
            continue;
        }

        // 非块赋值跳过
        if (rhs.type !== TokenType.LBrace) {
            index += 3;
            continue;
        }

        const techId = tok.value;
        const startLine = tok.line;
        let areaRaw: string | undefined;
        let tier: number | undefined;
        let cost: number | undefined;
        let weight: number | undefined;
        let category = '';
        let icon = '';
        let isRareFlag: boolean | undefined;
        let isDangerous = false;
        let isStartTech = false;
        let levels: number | undefined;
        let gateway: string | undefined;
        const prereqIds: string[] = [];

        let cursor = index + 3;
        while (cursor < tokens.length) {
            const child = tokens[cursor]!;
            if (child.type === TokenType.RBrace) { cursor++; break; }
            if (child.type === TokenType.EOF) break;
            if (child.type === TokenType.LBrace) {
                cursor = skipBalancedBlock(tokens, cursor);
                continue;
            }
            const childEq = tokens[cursor + 1];
            const childRhs = tokens[cursor + 2];
            if (!isAtomToken(child) || (childEq?.type !== TokenType.Equals && childEq?.type !== TokenType.Operator) || !childRhs) {
                cursor++;
                continue;
            }
            const field = child.value.toLowerCase();
            if (childRhs.type === TokenType.LBrace) {
                if (field === 'category') {
                    const list = readFlatList(tokens, cursor + 2);
                    if (!category && list.items.length > 0) category = list.items[0]!;
                    cursor = list.next;
                    continue;
                }
                if (field === 'prerequisites') {
                    const list = readFlatList(tokens, cursor + 2);
                    for (const item of list.items) {
                        if (/^[a-zA-Z][a-zA-Z0-9_]*$/.test(item)) prereqIds.push(item);
                    }
                    cursor = list.next;
                    continue;
                }
                // 跳过 weight_modifier / ai_weight / modifier / potential 等子块，防止内部字段污染顶层属性
                cursor = skipBalancedBlock(tokens, cursor + 2);
                continue;
            }

            if (childEq.type === TokenType.Equals) {
                if (field === 'area') areaRaw = childRhs.value;
                else if (field === 'tier') tier = evalTechNumber(childRhs.value, scriptValues);
                else if (field === 'cost') cost = evalTechNumber(childRhs.value, scriptValues);
                else if (field === 'weight') weight = evalTechNumber(childRhs.value, scriptValues);
                else if (field === 'icon') icon = childRhs.value;
                else if (field === 'is_rare') isRareFlag = parseBoolFlag(childRhs.value);
                else if (field === 'is_dangerous') isDangerous = parseBoolFlag(childRhs.value) === true;
                else if (field === 'start_tech') isStartTech = parseBoolFlag(childRhs.value) === true;
                else if (field === 'levels') levels = evalTechNumber(childRhs.value, scriptValues);
                else if (field === 'gateway') gateway = childRhs.value;
            }
            cursor += 3;
        }
        index = cursor;

        // 仅保留含 area 字段的顶层科技定义块
        if (!areaRaw) continue;

        const resolvedWeight = weight ?? 0;
        // 显式 is_rare = no 优先于 weight = 0；未声明 is_rare 时保持既有判定（weight === 0 视为稀有）
        const isRare = isRareFlag !== undefined ? isRareFlag : (weight === 0);
        const node: TechNode = {
            id: techId,
            area: normalizeArea(areaRaw),
            tier: tier !== undefined ? Math.trunc(tier) : 0,
            category,
            cost: cost ?? 0,
            weight: resolvedWeight,
            icon,
            title: techId,
            description: undefined,
            isRare,
            isDangerous,
            isStartTech,
            file: filePath,
            line: startLine,
        };
        if (levels !== undefined) {
            node.levels = Math.trunc(levels);
            node.isRepeatable = levels === -1 || levels > 1;
        }
        if (gateway) node.gateway = gateway;
        nodes.push(node);

        const seenPrereq = new Set<string>();
        for (const prereqId of prereqIds) {
            if (prereqId === techId || seenPrereq.has(prereqId)) continue;
            seenPrereq.add(prereqId);
            edges.push({ source: prereqId, target: techId });
        }
    }

    return { nodes, edges };
}

function normalizeArea(area: string): TechArea {
    const a = area.toLowerCase();
    if (a === 'physics') return 'physics';
    if (a === 'society') return 'society';
    if (a === 'engineering') return 'engineering';
    return 'unknown';
}

// ─── Graph utilities ──────────────────────────────────────────────────────────

export function mergeTechGraphs(graphs: TechGraph[]): TechGraph {
    const nodeMap = new Map<string, TechNode>();
    const allEdges: TechEdge[] = [];

    for (const g of graphs) {
        for (const node of g.nodes) {
            nodeMap.set(node.id, node);
        }
        allEdges.push(...g.edges);
    }

    // Deduplicate edges
    const seen = new Set<string>();
    const edges: TechEdge[] = [];
    for (const e of allEdges) {
        const key = `${e.source}→${e.target}`;
        if (!seen.has(key)) { seen.add(key); edges.push(e); }
    }

    return { nodes: Array.from(nodeMap.values()), edges };
}

/**
 * From a seed set of tech IDs, BFS-expand to find their prerequisites
 * and all techs that depend on them.
 */
export function extractTechSubgraph(
    full: TechGraph,
    seedIds: Set<string>,
    depth: number = 8,
): TechGraph {
    const visited = new Set<string>();
    let frontier = [...seedIds];

    for (let d = 0; d < depth && frontier.length > 0; d++) {
        const next: string[] = [];
        for (const id of frontier) {
            if (visited.has(id)) continue;
            visited.add(id);
            for (const e of full.edges) {
                if (e.target === id && !visited.has(e.source)) next.push(e.source);
                if (e.source === id && !visited.has(e.target)) next.push(e.target);
            }
        }
        frontier = next;
    }
    for (const id of frontier) visited.add(id);

    const nodes = full.nodes.filter(n => visited.has(n.id));
    const nodeIds = new Set(nodes.map(n => n.id));
    const edges = full.edges.filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));
    return { nodes, edges };
}