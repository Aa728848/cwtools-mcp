/**
 * Solar System Initializer Parser
 * Parses Stellaris solar_system_initializers .txt files into structured data
 * for the visual preview.
 */

// ─── Data Types ─────────────────────────────────────────────────────────────
import { PdxTokenParser, type PdxNode } from './guiParser';

export type ValueOrRange =
    | { type: 'fixed'; value: number }
    | { type: 'range'; min: number; max: number }
    | { type: 'random' };

// ─── 4.6 引擎常量（源自 common/defines/00_defines.txt） ─────────────────────

export const SYSTEM_MIN_INNER_RADIUS = 150;
export const SYSTEM_INNER_RADIUS_OFFSET = 30;
export const SYSTEM_OUTER_RADIUS_OFFSET = 100;
export const CELESTIAL_WARNING_COORDINATE_VALUE = 600;
const MAX_REPEAT_INSTANCES = 64;

/**
 * 4.6 引擎统一轨道极坐标公式（FUN_01cfd040 与 CSpawnMegaStructureEffect::ExecuteActual）：
 * x = baseX - cos(angleRad) * radius, y = baseY - sin(angleRad) * radius
 */
export function orbitalOffsetToWorld(radius: number, angleDeg: number): { x: number; y: number } {
    const rad = (angleDeg * Math.PI) / 180;
    return {
        x: -Math.cos(rad) * radius,
        y: -Math.sin(rad) * radius,
    };
}

export interface AsteroidBelt {
    beltType: string;       // rocky_asteroid_belt, icy_asteroid_belt
    radius: number;
    line: number;
    /** true 表示来自 init_effect 中的 add_asteroid_belt */
    fromEffect?: boolean;
}

export interface BodyInstanceCoord {
    orbitRadius: number;
    orbitAngle: number;
}

export type MegastructureBuildType = 'around_planet' | 'inside_gravity_well' | 'outside_gravity_well';

export interface SystemMegastructure {
    type: string;
    name?: string;
    planetRef?: string;
    coordsFromRef?: string;
    graphicalCulture?: string;
    orbitDistance: ValueOrRange;
    orbitAngle: ValueOrRange;
    randomPos: boolean;
    /** 若定义已知，记录该巨构的 build_type（用于 random_pos 距离分布） */
    buildType?: MegastructureBuildType;
    /** 宿主天体的起始行号（供 scales_with_planet / scale_offset / rotate_to_center 关联） */
    hostBodyLine?: number;
    /** 轨道中心坐标（供 rotate_to_center = yes 计算指向向量） */
    centerX?: number;
    centerY?: number;
    line: number;
    endLine: number;
    /** 解析后的星系空间坐标（2D 平面 X/Y，单位与轨道半径一致） */
    resolvedX: number;
    resolvedY: number;
    resolvedAngleDeg: number;
    /** 定位来源说明，便于检视器展示 */
    positionSource: string;
}

export interface AmbientInstanceTransform {
    x: number;
    y: number;
    z: number;
    angleDeg: number;
}

export interface SystemAmbientObject {
    type: string;
    locationRef?: string;
    entityOffset?: ValueOrRange;
    entityOffsetAngle?: ValueOrRange;
    entityOffsetHeight?: ValueOrRange;
    scale?: number;
    scriptedScale?: string;
    entityScaleToSize?: boolean;
    use3dLocation?: boolean;
    entityFaceObjectRef?: string;
    baseAngleTowardsRef?: string;
    /** 若定位到有效天体，记录其起始行号（供 use_3d_location / entity_scale_to_size 关联） */
    locationBodyLine?: number;
    /** 是否显式指定了朝向目标（否则按引擎默认做随机 Y 轴旋转） */
    hasFaceTarget?: boolean;
    repeatCount: number;
    line: number;
    endLine: number;
    resolvedX: number;
    resolvedY: number;
    resolvedZ: number;
    resolvedAngleDeg: number;
    /** 展开后的全部实例坐标（含 repeatCount > 1 或 solar_system 散点，最多 MAX_REPEAT_INSTANCES 个） */
    instances: AmbientInstanceTransform[];
    positionSource: string;
}

export interface RingSegment {
    line: number;         // body line for lookup
    endLine: number;
    planetClass: string;
    name?: string;
    /** 若环段通过 `init_effect = { set_planet_entity = { entity = ... } }` 覆写了模型，透传给 3D 视图 */
    entity?: string;
    startAngle: number;   // degrees
    endAngle: number;     // degrees
    color: string;        // fill color for this segment
}

export interface RingGroup {
    orbitRadius: number;
    segments: RingSegment[];
    totalAngle: number;   // total arc degrees
    firstLine: number;    // line of first segment
    lastEndLine: number;  // endLine of last segment
    changeOrbitLine: number;  // line of the change_orbit that positions this ring
    changeOrbitValue: number; // value of that change_orbit
}

export interface CelestialBody {
    bodyType: 'star' | 'planet' | 'moon';
    name?: string;
    planetClass: string;
    /** 直接在 planet/moon 块或 init_effect set_planet_entity 中指定的实体覆盖 */
    entity?: string;
    orbitDistance: ValueOrRange;
    orbitAngle: ValueOrRange;
    size: ValueOrRange;
    /** `size` 缺省或为 `random` 时使用行星类的 `planet_size` 默认范围。 */
    sizeUsesClassDefault?: boolean;
    count: ValueOrRange;
    hasRing: boolean;
    homePlanet: boolean;
    startingPlanet: boolean;
    moons: CelestialBody[];
    /** Nested planets (for binary/trinary star sub-systems) */
    subPlanets: CelestialBody[];
    /** Nested sub-planet change_orbit cumulative offsets */
    subPlanetChangeOrbitOffsets?: number[];
    flags: string[];
    /** 该天体 init_effect 内保存的 event_target / global_event_target 名称 */
    savedEventTargets?: string[];
    line: number;
    endLine: number;
    changeOrbit: number;
    /** Per-moon cumulative change_orbit offsets from parent block */
    moonChangeOrbitOffsets: number[];
    /** Line numbers of the last change_orbit before each moon */
    moonChangeOrbitLines: number[];
    // Resolved values for rendering
    resolvedOrbitRadius: number;   // cumulative distance from parent center
    resolvedOrbitAngle: number;    // cumulative degrees within the sibling level
    resolvedSize: number;
    resolvedCount: number;
    /** count > 1 时除主身外的其余实例轨道与角度 */
    extraInstances?: BodyInstanceCoord[];
    // Ring world grouping
    isRingSegment?: boolean;       // true for all ring segments
    ringGroup?: RingGroup;         // set on the FIRST segment of a ring group
    ringSegmentHidden?: boolean;   // true for non-anchor segments (skip rendering)
    ringGroupAnchorLine?: number;  // line of the anchor body for this ring group
}

export interface SystemStarbase {
    name?: string;
    size?: string;
    owner?: string;
    modules: string[];
    buildings: string[];
    line: number;
    endLine: number;
    resolvedX: number;
    resolvedY: number;
}

export interface SystemFleet {
    name?: string;
    owner?: string;
    locationRef?: string;
    shipDesigns: string[];
    shipCount: number;
    line: number;
    endLine: number;
    resolvedX: number;
    resolvedY: number;
    positionSource: string;
}

export interface SystemEffectHint {
    kind: 'every_system_planet' | 'random_system_planet' | 'if' | 'else_if' | 'else' | 'random_list';
    summary: string;
    line: number;
}

export interface SolarSystem {
    key: string;                // top-level block identifier
    displayName?: string;       // name = "..." value
    starClass: string;          // class = sc_g, etc.
    entity?: string;            // optional system-level entity override
    flags: string[];
    usage?: string;
    maxInstances?: number;
    spawnOdds?: number;
    preventAnomalies?: boolean;
    scaledSpawnChance?: number;
    /** 按 4.6 CalculateRadius 计算的星系内半径 / 外半径 / 警告线 */
    innerRadius: number;
    outerRadius: number;
    warningRadius: number;
    asteroidBelts: AsteroidBelt[];
    bodies: CelestialBody[];    // all top-level bodies (star + planets)
    megastructures: SystemMegastructure[];
    ambientObjects: SystemAmbientObject[];
    /** init_effect 中静态提取的星基、初始舰队与动态脚本分支提示 */
    starbases?: SystemStarbase[];
    fleets?: SystemFleet[];
    effectHints?: SystemEffectHint[];
    line: number;
    endLine: number;
}

import { TokenType, Token, tokenize } from './pdxTokenizer';

// ─── Parser ─────────────────────────────────────────────────────────────────

// ─── Helpers ────────────────────────────────────────────────────────────────

/** 无 eval 的安全四则算术求值器，用于解析 `@[ ... ]` 中的简单常量表达式 */
function evalSimpleArithExpr(expr: string, vars: Map<string, number>): number | undefined {
    const inner = expr.replace(/^@\[\s*|\s*\]$/g, '').trim();
    if (!inner) return undefined;
    const tokens = inner.match(/@[A-Za-z0-9_]+|\d+(?:\.\d+)?|[()+\-*/]/g);
    if (!tokens || tokens.join('').length !== inner.replace(/\s+/g, '').length) return undefined;
    let pos = 0;
    const parsePrimary = (): number | undefined => {
        const tok = tokens[pos++];
        if (!tok) return undefined;
        if (tok === '(') {
            const v = parseAddSub();
            if (tokens[pos++] !== ')') return undefined;
            return v;
        }
        if (tok === '-') {
            const v = parsePrimary();
            return v === undefined ? undefined : -v;
        }
        if (tok === '+') return parsePrimary();
        if (tok.startsWith('@')) return vars.get(tok);
        const n = parseFloat(tok);
        return Number.isFinite(n) ? n : undefined;
    };
    const parseMulDiv = (): number | undefined => {
        let left = parsePrimary();
        if (left === undefined) return undefined;
        while (tokens[pos] === '*' || tokens[pos] === '/') {
            const op = tokens[pos++];
            const right = parsePrimary();
            if (right === undefined || (op === '/' && right === 0)) return undefined;
            left = op === '*' ? left * right : left / right;
        }
        return left;
    };
    const parseAddSub = (): number | undefined => {
        let left = parseMulDiv();
        if (left === undefined) return undefined;
        while (tokens[pos] === '+' || tokens[pos] === '-') {
            const op = tokens[pos++];
            const right = parseMulDiv();
            if (right === undefined) return undefined;
            left = op === '+' ? left + right : left - right;
        }
        return left;
    };
    const out = parseAddSub();
    return pos === tokens.length && out !== undefined && Number.isFinite(out) ? out : undefined;
}

/** 解析文件级 `@variable = <number | @[ expr ]>` 数值常量（支持简单依赖与四则运算） */
function extractScriptedVariables(nodes: PdxNode[]): Map<string, number> {
    const vars = new Map<string, number>();
    for (const n of nodes) {
        if (!n.key.startsWith('@') || n.children || n.value === undefined) continue;
        if (typeof n.value === 'number' && Number.isFinite(n.value)) {
            vars.set(n.key, n.value);
            continue;
        }
        const raw = String(n.value).trim();
        if (raw.startsWith('@[')) {
            const calc = evalSimpleArithExpr(raw, vars);
            if (calc !== undefined) vars.set(n.key, calc);
            continue;
        }
        const num = parseFloat(raw);
        if (Number.isFinite(num)) vars.set(n.key, num);
    }
    return vars;
}

/** 解析数值字面量、`@variable` 引用或 `@[ expr ]` 常量表达式 */
function resolveNumberToken(raw: unknown, variables: Map<string, number>): number | undefined {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.startsWith('@[')) {
            return evalSimpleArithExpr(trimmed, variables);
        }
        if (trimmed.startsWith('@')) {
            const v = variables.get(trimmed);
            return v !== undefined && Number.isFinite(v) ? v : undefined;
        }
        const parsed = parseFloat(trimmed);
        if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
}

function numProp(nodes: PdxNode[], key: string, variables?: Map<string, number>): number | undefined {
    const n = nodes.find(n => n.key === key && !n.children && n.value !== undefined);
    if (!n) return undefined;
    if (variables) return resolveNumberToken(n.value, variables);
    return typeof n.value === 'number' ? n.value : undefined;
}

function strProp(nodes: PdxNode[], key: string): string | undefined {
    const n = nodes.find(n => n.key === key && n.value !== undefined);
    return n !== undefined ? String(n.value) : undefined;
}

/**
 * Parse a value that could be: a number, @variable, { min = X max = Y }, or "random"
 */
function parseValueOrRange(
    nodes: PdxNode[],
    key: string,
    defaultValue = 0,
    variables: Map<string, number> = new Map(),
): ValueOrRange {
    // Check for block form: key = { min = X max = Y }
    const blockNode = nodes.find(n => n.key === key && n.children);
    if (blockNode?.children) {
        const min = numProp(blockNode.children, 'min', variables);
        const max = numProp(blockNode.children, 'max', variables);
        if (min !== undefined && max !== undefined) {
            return { type: 'range', min, max };
        }
        // fallback: if single value in block
        const val = numProp(blockNode.children, 'value', variables);
        if (val !== undefined) return { type: 'fixed', value: val };
    }

    // Check for scalar value
    const scalarNode = nodes.find(n => n.key === key && n.value !== undefined && !n.children);
    if (scalarNode) {
        if (scalarNode.value === 'random') return { type: 'random' };
        const resolved = resolveNumberToken(scalarNode.value, variables);
        if (resolved !== undefined) return { type: 'fixed', value: resolved };
    }

    return { type: 'fixed', value: defaultValue };
}

/** 解析可选的 ValueOrRange（字段缺失时返回 undefined） */
function parseOptionalValueOrRange(
    nodes: PdxNode[],
    key: string,
    variables: Map<string, number>,
): ValueOrRange | undefined {
    const exists = nodes.some(n => n.key === key);
    if (!exists) return undefined;
    return parseValueOrRange(nodes, key, 0, variables);
}

/** Resolve a ValueOrRange to a stable preview value. Ranges use their midpoint. */
function resolveValue(v: ValueOrRange, randomFallback = 0): number {
    switch (v.type) {
        case 'fixed': return v.value;
        case 'range': return (v.min + v.max) / 2;
        case 'random': return randomFallback;
    }
}

/** Keep random orbit distances visible while preserving sibling-relative accumulation. */
function resolveOrbitDistance(v: ValueOrRange): number {
    return resolveValue(v, 10);
}

/** Deterministic PRNG fraction in [0, 1) */
function seededFraction(seed: number): number {
    const x = Math.sin(seed * 9999.137 + 17.31) * 10000;
    return Math.abs(x - Math.floor(x));
}

/** Resolve orbit_angle=random to a deterministic angle while ranges use their midpoint. */
function resolveOrbitAngle(v: ValueOrRange, seed: number): number {
    if (v.type !== 'random') return resolveValue(v);
    const x = Math.sin(seed * 9999) * 10000;
    const fraction = Math.abs(x - Math.floor(x));
    return fraction * 360;
}

/** Resolve count specifically (default 1) */
function resolveCount(v: ValueOrRange): number {
    switch (v.type) {
        case 'fixed': return Math.max(1, v.value);
        case 'range': return Math.round((v.min + v.max) / 2);
        case 'random': return 1;
    }
}

/** 解析 change_orbit 节点的有效偏移值（支持数字、@variable、{ min max }、random） */
function resolveChangeOrbitNode(node: PdxNode, variables: Map<string, number>): number {
    if (node.children) {
        const min = numProp(node.children, 'min', variables);
        const max = numProp(node.children, 'max', variables);
        if (min !== undefined && max !== undefined) return (min + max) / 2;
        const val = numProp(node.children, 'value', variables);
        if (val !== undefined) return val;
        return 0;
    }
    if (node.value === 'random') return 10;
    return resolveNumberToken(node.value, variables) ?? 0;
}

/** Convert an absolute rendered angle back to Stellaris' sibling-relative orbit_angle value. */
function toRelativeOrbitAngle(resolvedAngle: number, previousSiblingResolvedAngle = 0): number {
    const delta = resolvedAngle - previousSiblingResolvedAngle;
    return ((delta % 360) + 360) % 360;
}

/** Extract flags from a `flags = { flag1 flag2 }` block */
function parseFlags(nodes: PdxNode[]): string[] {
    const flagsNode = nodes.find(n => n.key === 'flags' && n.children);
    if (!flagsNode?.children) return [];
    return flagsNode.children.map(n => n.key);
}

// ─── Build Celestial Bodies ─────────────────────────────────────────────────

interface RawBodyInitEffects {
    body: CelestialBody;
    initEffectNodes: PdxNode[];
}

function buildBody(
    bodyType: 'star' | 'planet' | 'moon',
    nodes: PdxNode[],
    line: number,
    endLine: number,
    variables: Map<string, number>,
    effectCollector: RawBodyInitEffects[],
): CelestialBody {
    const name = strProp(nodes, 'name');
    const planetClass = strProp(nodes, 'class') ?? '';
    const entity = strProp(nodes, 'entity');
    const orbitDistance = parseValueOrRange(nodes, 'orbit_distance', 0, variables);
    const orbitAngle = parseValueOrRange(nodes, 'orbit_angle', 0, variables);
    const size = parseValueOrRange(nodes, 'size', 15, variables);
    const hasSizeProperty = nodes.some(n => n.key === 'size');
    const count = parseValueOrRange(nodes, 'count', 0, variables);
    const hasRing = strProp(nodes, 'has_ring') === 'yes';
    const homePlanet = strProp(nodes, 'home_planet') === 'yes';
    const startingPlanet = strProp(nodes, 'starting_planet') === 'yes';
    const firstChangeOrbitNode = nodes.find(n => n.key === 'change_orbit');
    const changeOrbit = firstChangeOrbitNode ? resolveChangeOrbitNode(firstChangeOrbitNode, variables) : 0;
    const flags = parseFlags(nodes);

    // Parse moons and sub-planets with inter-body change_orbit tracking
    // (change_orbit between moon/planet declarations offsets subsequent bodies)
    const moons: CelestialBody[] = [];
    const subPlanets: CelestialBody[] = [];
    const moonChangeOrbitOffsets: number[] = [];
    const moonChangeOrbitLines: number[] = [];
    const subPlanetChangeOrbitOffsets: number[] = [];
    const initEffectNodes: PdxNode[] = [];
    let interMoonChangeOrbit = 0;
    let interSubChangeOrbit = 0;
    let lastChangeOrbitLine = -1;
    for (const n of nodes) {
        if (n.key === 'change_orbit') {
            const delta = resolveChangeOrbitNode(n, variables);
            interMoonChangeOrbit += delta;
            interSubChangeOrbit += delta;
            lastChangeOrbitLine = n.line;
        } else if (n.key === 'moon' && n.children) {
            moons.push(buildBody('moon', n.children, n.line, n.endLine ?? n.line, variables, effectCollector));
            moonChangeOrbitOffsets.push(interMoonChangeOrbit);
            moonChangeOrbitLines.push(lastChangeOrbitLine);
        } else if (n.key === 'planet' && n.children) {
            subPlanets.push(buildBody('planet', n.children, n.line, n.endLine ?? n.line, variables, effectCollector));
            subPlanetChangeOrbitOffsets.push(interSubChangeOrbit);
        } else if (n.key === 'init_effect' && n.children) {
            initEffectNodes.push(...n.children);
        }
    }

    const body: CelestialBody = {
        bodyType,
        name,
        planetClass,
        entity,
        orbitDistance,
        orbitAngle,
        size,
        sizeUsesClassDefault: !hasSizeProperty || size.type === 'random',
        count,
        hasRing,
        homePlanet,
        startingPlanet,
        moons,
        subPlanets,
        subPlanetChangeOrbitOffsets: subPlanetChangeOrbitOffsets.length > 0 ? subPlanetChangeOrbitOffsets : undefined,
        flags,
        line,
        endLine,
        changeOrbit,
        moonChangeOrbitOffsets,
        moonChangeOrbitLines,
        resolvedOrbitRadius: 0,
        resolvedOrbitAngle: 0,
        resolvedSize: 0,
        resolvedCount: 1,
    };
    if (initEffectNodes.length > 0) {
        effectCollector.push({ body, initEffectNodes });
    }
    return body;
}

// ─── Recursive Moon / Sub-Planet Resolution ────────────────────────────────

/**
 * 推进单个天体（含 `count > 1` 的逐实例累加，对齐 4.6 FUN_01859610）。
 * 返回更新后的 `(cumulativeOrbit, cumulativeAngle)`。
 */
function resolveBodySequenceItem(
    body: CelestialBody,
    cumulativeOrbit: number,
    cumulativeAngle: number,
): { cumulativeOrbit: number; cumulativeAngle: number } {
    const dist = resolveOrbitDistance(body.orbitDistance);
    const firstAngle = resolveOrbitAngle(body.orbitAngle, body.line);
    const count = resolveCount(body.count);

    let orb = cumulativeOrbit + dist;
    let ang = cumulativeAngle + firstAngle;
    body.resolvedOrbitRadius = orb;
    body.resolvedOrbitAngle = ang;
    body.resolvedSize = resolveValue(body.size, 15);
    body.resolvedCount = count;

    if (count > 1) {
        const extras: BodyInstanceCoord[] = [];
        for (let idx = 1; idx < count; idx++) {
            const instDist = resolveOrbitDistance(body.orbitDistance);
            const instAngle = resolveOrbitAngle(body.orbitAngle, body.line + idx * 17);
            orb += instDist;
            ang += instAngle;
            extras.push({ orbitRadius: orb, orbitAngle: ang });
        }
        body.extraInstances = extras;
    }

    return { cumulativeOrbit: orb, cumulativeAngle: ang };
}

/**
 * Resolve orbit, angle, size for all moons of a parent body, recursively.
 * Handles change_orbit offsets from the parent block (moonChangeOrbitOffsets).
 */
function resolveMoonsRecursive(parent: CelestialBody): void {
    let moonCumulativeOrbit = 0;
    let moonCumulativeAngle = 0;
    for (let mi = 0; mi < parent.moons.length; mi++) {
        const moon = parent.moons[mi]!;
        // Apply parent-block change_orbit that precedes this moon (delta from cumulative offsets)
        const parentOffset = (parent.moonChangeOrbitOffsets[mi] ?? 0)
            - (mi > 0 ? (parent.moonChangeOrbitOffsets[mi - 1] ?? 0) : 0);
        moonCumulativeOrbit += parentOffset;
        const next = resolveBodySequenceItem(moon, moonCumulativeOrbit, moonCumulativeAngle);
        moonCumulativeOrbit = next.cumulativeOrbit;
        moonCumulativeAngle = next.cumulativeAngle;

        // Recursively resolve sub-moons
        if (moon.moons.length > 0) {
            resolveMoonsRecursive(moon);
        }
    }
}

/** 递归解析双星/三星子行星（含子行星之间的 change_orbit） */
function resolveSubPlanetsRecursive(parent: CelestialBody): void {
    let subCumulativeOrbit = 0;
    let subCumulativeAngle = 0;
    for (let si = 0; si < parent.subPlanets.length; si++) {
        const sub = parent.subPlanets[si]!;
        const offsets = parent.subPlanetChangeOrbitOffsets;
        if (offsets) {
            const parentOffset = (offsets[si] ?? 0) - (si > 0 ? (offsets[si - 1] ?? 0) : 0);
            subCumulativeOrbit += parentOffset;
        }
        const next = resolveBodySequenceItem(sub, subCumulativeOrbit, subCumulativeAngle);
        subCumulativeOrbit = next.cumulativeOrbit;
        subCumulativeAngle = next.cumulativeAngle;
        resolveMoonsRecursive(sub);
        if (sub.subPlanets.length > 0) {
            resolveSubPlanetsRecursive(sub);
        }
    }
}

/**
 * Recursively detect and group ring world segments inside moons at any depth.
 */
function groupRingWorldsRecursive(bodies: CelestialBody[], ringWorlds?: Set<string>): void {
    for (const body of bodies) {
        if (body.moons.length >= 2) {
            const moonChangeOrbitMap = body.moons.map((m, i) => ({
                line: body.moonChangeOrbitLines[i] ?? m.line,
                value: body.moonChangeOrbitOffsets[i] ?? m.changeOrbit,
            }));
            groupRingWorlds(body.moons, moonChangeOrbitMap, ringWorlds);
        }
        // Recurse into moons (for sub-moons that might be ring worlds)
        if (body.moons.length > 0) {
            groupRingWorldsRecursive(body.moons, ringWorlds);
        }
        // Recurse into sub-planets
        for (const sub of body.subPlanets) {
            if (sub.moons.length >= 2) {
                const subMoonMap = sub.moons.map((m, i) => ({
                    line: sub.moonChangeOrbitLines[i] ?? m.line,
                    value: sub.moonChangeOrbitOffsets[i] ?? m.changeOrbit,
                }));
                groupRingWorlds(sub.moons, subMoonMap, ringWorlds);
            }
            if (sub.moons.length > 0) {
                groupRingWorldsRecursive(sub.moons, ringWorlds);
            }
        }
    }
}

// ─── init_effect 解析（巨构 / 环境物体 / 小行星带 / 目标追踪） ──────────────

interface BodyCoord {
    x: number;
    y: number;
    body?: CelestialBody;
}

interface PendingMega {
    node: PdxNode;
    contextBody?: CelestialBody;
}

interface PendingAmbient {
    node: PdxNode;
    contextBody?: CelestialBody;
    repeatCount: number;
}

interface PendingStarbase {
    node: PdxNode;
    contextBody?: CelestialBody;
}

interface PendingFleet {
    node: PdxNode;
    contextBody?: CelestialBody;
}

/** 递归扫描 init_effect 块：收集 event_target、flags、set_planet_entity、add_asteroid_belt、spawn_megastructure、create_ambient_object、create_starbase、create_fleet 及条件/随机分支提示 */
function scanInitEffectNodes(
    nodes: PdxNode[],
    contextBody: CelestialBody | undefined,
    systemFlags: string[],
    asteroidBelts: AsteroidBelt[],
    variables: Map<string, number>,
    targetMap: Map<string, BodyCoord>,
    bodyCoords: Map<CelestialBody, BodyCoord>,
    pendingMegas: PendingMega[],
    pendingAmbients: PendingAmbient[],
    pendingStarbases: PendingStarbase[],
    pendingFleets: PendingFleet[],
    effectHints: SystemEffectHint[],
    repeatMultiplier: number,
    depth = 0,
): void {
    if (depth > 8) return;
    for (const n of nodes) {
        if ((n.key === 'save_event_target_as' || n.key === 'save_global_event_target_as') && typeof n.value === 'string') {
            const name = n.value.trim();
            if (name && contextBody) {
                const coord = bodyCoords.get(contextBody);
                if (coord) targetMap.set(name.toLowerCase(), coord);
                if (!contextBody.savedEventTargets) contextBody.savedEventTargets = [];
                if (!contextBody.savedEventTargets.includes(name)) contextBody.savedEventTargets.push(name);
            }
        } else if ((n.key === 'set_planet_flag' || n.key === 'set_carrier_flag') && n.value !== undefined && contextBody) {
            const flag = String(n.value);
            if (flag && !contextBody.flags.includes(flag)) contextBody.flags.push(flag);
        } else if (n.key === 'set_star_flag' && n.value !== undefined) {
            const flag = String(n.value);
            if (flag && !systemFlags.includes(flag)) systemFlags.push(flag);
        } else if (n.key === 'set_planet_entity' && n.children && contextBody) {
            const ent = strProp(n.children, 'entity');
            if (ent) contextBody.entity = ent;
        } else if (n.key === 'add_asteroid_belt' && n.children) {
            const beltType = strProp(n.children, 'type') ?? 'rocky_asteroid_belt';
            const radius = numProp(n.children, 'radius', variables) ?? 0;
            asteroidBelts.push({ beltType, radius, line: n.line, fromEffect: true });
        } else if (n.key === 'spawn_megastructure' && n.children) {
            pendingMegas.push({ node: n, contextBody });
        } else if (n.key === 'create_ambient_object' && n.children) {
            pendingAmbients.push({ node: n, contextBody, repeatCount: Math.min(MAX_REPEAT_INSTANCES, repeatMultiplier) });
        } else if (n.key === 'create_starbase' && n.children) {
            pendingStarbases.push({ node: n, contextBody });
        } else if (n.key === 'create_fleet' && n.children) {
            pendingFleets.push({ node: n, contextBody });
        } else if (n.key === 'while' && n.children) {
            const rawCount = numProp(n.children, 'count', variables) ?? 1;
            const nextRepeat = Math.max(1, Math.min(MAX_REPEAT_INSTANCES, Math.round(repeatMultiplier * Math.max(1, rawCount))));
            scanInitEffectNodes(
                n.children,
                contextBody,
                systemFlags,
                asteroidBelts,
                variables,
                targetMap,
                bodyCoords,
                pendingMegas,
                pendingAmbients,
                pendingStarbases,
                pendingFleets,
                effectHints,
                nextRepeat,
                depth + 1,
            );
        } else if (n.key === 'every_system_planet' || n.key === 'random_system_planet') {
            if (n.children) {
                effectHints.push({ kind: n.key, summary: `${n.key} (dynamic scope)`, line: n.line });
                scanInitEffectNodes(
                    n.children, contextBody, systemFlags, asteroidBelts, variables, targetMap, bodyCoords,
                    pendingMegas, pendingAmbients, pendingStarbases, pendingFleets, effectHints, repeatMultiplier, depth + 1,
                );
            }
        } else if ((n.key === 'prev' || n.key === 'solar_system' || n.key === 'system_star' || n.key === 'if' || n.key === 'else' || n.key === 'else_if' || n.key === 'random_list') && n.children) {
            if (n.key === 'if' || n.key === 'else_if' || n.key === 'else') {
                const cond = n.children.find(c => c.key === 'limit' && c.children);
                const condText = cond?.children?.map(c => c.key).slice(0, 3).join(', ') ?? '';
                effectHints.push({ kind: n.key, summary: condText ? `${n.key} (${condText})` : n.key, line: n.line });
            } else if (n.key === 'random_list') {
                const weights = n.children.filter(c => /^\d+$/.test(c.key)).map(c => c.key).join('/');
                effectHints.push({ kind: 'random_list', summary: weights ? `random_list [${weights}]` : 'random_list', line: n.line });
            }
            const nextBody = n.key === 'prev' ? undefined : contextBody;
            scanInitEffectNodes(
                n.children,
                nextBody,
                systemFlags,
                asteroidBelts,
                variables,
                targetMap,
                bodyCoords,
                pendingMegas,
                pendingAmbients,
                pendingStarbases,
                pendingFleets,
                effectHints,
                repeatMultiplier,
                depth + 1,
            );
        }
    }
}

function lookupTargetCoord(
    ref: string | undefined,
    targetMap: Map<string, BodyCoord>,
    starCoord: BodyCoord,
): { coord: BodyCoord; source: string } | undefined {
    if (!ref) return undefined;
    const trimmed = ref.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'system_star' || lower === 'star') {
        return { coord: starCoord, source: 'system_star' };
    }
    if (lower === 'solar_system' || lower === 'system') {
        return undefined;
    }
    if (lower.startsWith('event_target:')) {
        const key = lower.slice('event_target:'.length);
        const found = targetMap.get(key);
        if (found) return { coord: found, source: trimmed };
    }
    const direct = targetMap.get(lower);
    if (direct) return { coord: direct, source: trimmed };
    return undefined;
}

/** 计算所有天体相对于星系中心 (0, 0) 的世界坐标（统一使用 4.6 公式） */
function computeBodyWorldCoords(
    bodies: CelestialBody[],
    parentX: number,
    parentY: number,
    out: Map<CelestialBody, BodyCoord>,
): number {
    let maxOrbit = 0;
    for (const body of bodies) {
        const offset = orbitalOffsetToWorld(body.resolvedOrbitRadius, body.resolvedOrbitAngle);
        const x = parentX + offset.x;
        const y = parentY + offset.y;
        out.set(body, { x, y, body });
        const distFromCenter = Math.hypot(x, y);
        if (distFromCenter > maxOrbit) maxOrbit = distFromCenter;
        if (body.extraInstances) {
            for (const inst of body.extraInstances) {
                const eo = orbitalOffsetToWorld(inst.orbitRadius, inst.orbitAngle);
                const ed = Math.hypot(parentX + eo.x, parentY + eo.y);
                if (ed > maxOrbit) maxOrbit = ed;
            }
        }
        if (body.moons.length > 0) {
            maxOrbit = Math.max(maxOrbit, computeBodyWorldCoords(body.moons, x, y, out));
        }
        if (body.subPlanets.length > 0) {
            maxOrbit = Math.max(maxOrbit, computeBodyWorldCoords(body.subPlanets, x, y, out));
        }
    }
    return maxOrbit;
}

function resolveMegastructure(
    pending: PendingMega,
    variables: Map<string, number>,
    targetMap: Map<string, BodyCoord>,
    bodyCoords: Map<CelestialBody, BodyCoord>,
    starCoord: BodyCoord,
    innerRadius: number,
    outerRadius: number,
    megastructureBuildTypes?: ReadonlyMap<string, MegastructureBuildType>,
): SystemMegastructure | undefined {
    const children = pending.node.children;
    if (!children) return undefined;
    const type = strProp(children, 'type');
    if (!type) return undefined;
    const name = strProp(children, 'name');
    const planetRef = strProp(children, 'planet');
    const coordsFromRef = strProp(children, 'coords_from');
    const graphicalCulture = strProp(children, 'graphical_culture');
    const orbitDistance = parseValueOrRange(children, 'orbit_distance', 0, variables);
    const orbitAngle = parseValueOrRange(children, 'orbit_angle', 0, variables);
    const randomPos = strProp(children, 'random_pos') === 'yes';
    const buildType: MegastructureBuildType = megastructureBuildTypes?.get(type) ?? 'around_planet';

    let dist = resolveValue(orbitDistance, 0);
    let angleDeg = resolveOrbitAngle(orbitAngle, pending.node.line);

    // 对齐 CSpawnMegaStructureEffect::ExecuteActual：random_pos = yes 时按 build_type 决定距离分布
    if (randomPos) {
        const uDist = seededFraction(pending.node.line * 37 + 11);
        const uAngle = seededFraction(pending.node.line * 53 + 29);
        if (buildType === 'inside_gravity_well') {
            // MEGASTRUCTURE_SYSTEM_CENTER_RADIUS = 0.25
            dist = innerRadius * (0.25 + uDist * 0.75);
        } else if (buildType === 'outside_gravity_well') {
            dist = innerRadius + uDist * Math.max(0, outerRadius - innerRadius);
        } else {
            dist = (uDist + 0.5) * dist;
        }
        angleDeg = uAngle * angleDeg;
    }

    let resolvedX = 0;
    let resolvedY = 0;
    let positionSource = 'system_center';
    let hostBodyLine: number | undefined;
    let centerX = starCoord.x;
    let centerY = starCoord.y;

    const coordsHit = lookupTargetCoord(coordsFromRef, targetMap, starCoord);
    const planetHit = lookupTargetCoord(planetRef, targetMap, starCoord);
    const selfCoord = pending.contextBody ? bodyCoords.get(pending.contextBody) : undefined;

    if (coordsHit) {
        resolvedX = coordsHit.coord.x;
        resolvedY = coordsHit.coord.y;
        hostBodyLine = coordsHit.coord.body?.line;
        centerX = coordsHit.coord.x;
        centerY = coordsHit.coord.y;
        positionSource = `coords_from: ${coordsHit.source}`;
    } else if (planetHit) {
        const offset = orbitalOffsetToWorld(dist, angleDeg);
        resolvedX = planetHit.coord.x + offset.x;
        resolvedY = planetHit.coord.y + offset.y;
        hostBodyLine = planetHit.coord.body?.line;
        centerX = planetHit.coord.x;
        centerY = planetHit.coord.y;
        positionSource = randomPos
            ? `${planetHit.source} (random_pos r≈${dist.toFixed(1)})`
            : dist !== 0 ? `${planetHit.source} + r=${dist}` : planetHit.source;
    } else if (selfCoord && !planetRef && !coordsFromRef) {
        const offset = orbitalOffsetToWorld(dist, angleDeg);
        resolvedX = selfCoord.x + offset.x;
        resolvedY = selfCoord.y + offset.y;
        hostBodyLine = selfCoord.body?.line;
        centerX = selfCoord.x;
        centerY = selfCoord.y;
        positionSource = randomPos
            ? `planet_scope (random_pos r≈${dist.toFixed(1)})`
            : dist !== 0 ? `planet_scope + r=${dist}` : 'planet_scope';
    } else {
        const offset = orbitalOffsetToWorld(dist, angleDeg);
        resolvedX = offset.x;
        resolvedY = offset.y;
        positionSource = coordsFromRef
            ? `unresolved(${coordsFromRef})`
            : planetRef
                ? `unresolved(${planetRef})`
                : randomPos
                    ? `origin (random_pos ${buildType} r≈${dist.toFixed(1)})`
                    : dist !== 0 ? `origin + r=${dist}` : 'origin';
    }

    return {
        type,
        name,
        planetRef,
        coordsFromRef,
        graphicalCulture,
        orbitDistance,
        orbitAngle,
        randomPos,
        buildType,
        hostBodyLine,
        centerX,
        centerY,
        line: pending.node.line,
        endLine: pending.node.endLine ?? pending.node.line,
        resolvedX,
        resolvedY,
        resolvedAngleDeg: angleDeg,
        positionSource,
    };
}

function resolveAmbientObject(
    pending: PendingAmbient,
    variables: Map<string, number>,
    targetMap: Map<string, BodyCoord>,
    bodyCoords: Map<CelestialBody, BodyCoord>,
    starCoord: BodyCoord,
    innerRadius: number,
): SystemAmbientObject | undefined {
    const children = pending.node.children;
    if (!children) return undefined;
    const type = strProp(children, 'type');
    if (!type) return undefined;

    const locationRef = strProp(children, 'location');
    const entityOffset = parseOptionalValueOrRange(children, 'entity_offset', variables);
    const entityOffsetAngle = parseOptionalValueOrRange(children, 'entity_offset_angle', variables);
    const entityOffsetHeight = parseOptionalValueOrRange(children, 'entity_offset_height', variables);
    const scaleRaw = children.find(n => n.key === 'scale' && !n.children && n.value !== undefined);
    const scale = scaleRaw ? resolveNumberToken(scaleRaw.value, variables) : undefined;
    const scriptedScale = strProp(children, 'scripted_scale');
    const entityScaleToSize = strProp(children, 'entity_scale_to_size') === 'yes';
    const use3dLocation = strProp(children, 'use_3d_location') === 'yes';
    const entityFaceObjectRef = strProp(children, 'entity_face_object');
    const baseAngleTowardsRef = strProp(children, 'base_angle_towards');

    const locLower = (locationRef ?? '').trim().toLowerCase();
    const isSystemScatter = !locationRef || locLower === 'solar_system' || locLower === 'system';
    const locHit = lookupTargetCoord(locationRef, targetMap, starCoord);
    const selfCoord = pending.contextBody ? bodyCoords.get(pending.contextBody) : undefined;
    const faceHit = lookupTargetCoord(entityFaceObjectRef, targetMap, starCoord);
    const baseAngleHit = lookupTargetCoord(baseAngleTowardsRef, targetMap, starCoord);

    const repeatCount = Math.max(1, Math.min(MAX_REPEAT_INSTANCES, pending.repeatCount));
    const offsetDist = entityOffset ? resolveValue(entityOffset, 0) : 0;
    const offsetAngleDeg = entityOffsetAngle ? resolveOrbitAngle(entityOffsetAngle, pending.node.line + 31) : 0;
    const offsetHeight = entityOffsetHeight ? resolveValue(entityOffsetHeight, 0) : 0;

    const instances: AmbientInstanceTransform[] = [];
    let positionSource = 'system_random';

    let locationBodyLine: number | undefined;
    const hasFaceTarget = Boolean(faceHit);

    if (!isSystemScatter && (locHit || selfCoord)) {
        const base = locHit?.coord ?? selfCoord!;
        locationBodyLine = base.body?.line;
        // 对齐 CCreateAmbientObjectEffect::ExecuteActual：若绑定到行星则默认 CalcOrbitalCoordinate(7, 0)
        // 若启用 use_3d_location 且指向有效天体，则在 3D 渲染阶段直接使用该天体三维坐标
        const baseOffset = base.body && !use3dLocation ? orbitalOffsetToWorld(7, 0) : { x: 0, y: 0 };
        const bx = base.x + baseOffset.x;
        const by = base.y + baseOffset.y;
        // 对齐 CCreateAmbientObjectEffect::ExecuteActual：
        // base_angle_towards 决定偏移方向：Atan2(dy, dx) 后减 90°，再与 (-sin, cos) 组合。
        const baseAngleDeg = baseAngleHit
            ? (Math.atan2(baseAngleHit.coord.y - by, baseAngleHit.coord.x - bx) * 180) / Math.PI - 90
            : 0;
        const finalAngleDeg = baseAngleDeg + offsetAngleDeg;
        const finalRad = (finalAngleDeg * Math.PI) / 180;
        // 源码公式：direction = (-sin(angle), cos(angle))
        const ox = -Math.sin(finalRad) * offsetDist;
        const oy = Math.cos(finalRad) * offsetDist;
        positionSource = locHit ? locHit.source : 'planet_scope';
        for (let i = 0; i < repeatCount; i++) {
            instances.push({
                x: bx + ox,
                y: by + oy,
                z: offsetHeight,
                angleDeg: finalAngleDeg,
            });
        }
    } else {
        // 对齐 CCreateAmbientObjectEffect::ExecuteActual：solar_system 使用三角形径向分布 [0, innerRadius]
        positionSource = isSystemScatter ? 'solar_system' : `unresolved(${locationRef})`;
        for (let i = 0; i < repeatCount; i++) {
            const seed = pending.node.line * 131 + i * 97;
            const u1 = seededFraction(seed + 1);
            const u2 = seededFraction(seed + 2);
            const tri = (u1 + u2) > 1 ? 2 - (u1 + u2) : (u1 + u2);
            const r = tri * innerRadius;
            const ang = seededFraction(seed + 3) * Math.PI * 2;
            instances.push({
                x: Math.cos(ang) * r,
                y: Math.sin(ang) * r,
                z: offsetHeight,
                angleDeg: (ang * 180) / Math.PI,
            });
        }
    }

    // entity_face_object 只决定朝向，并从环境物体最终位置指向目标；
    // 它不参与 entity_offset 的旋转，后者由 base_angle_towards 控制。
    if (faceHit) {
        for (const instance of instances) {
            const dx = faceHit.coord.x - instance.x;
            const dy = faceHit.coord.y - instance.y;
            if (dx * dx + dy * dy > 1e-8) {
                instance.angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI - 90;
            }
        }
    }

    const first = instances[0] ?? { x: 0, y: 0, z: 0, angleDeg: 0 };
    return {
        type,
        locationRef,
        entityOffset,
        entityOffsetAngle,
        entityOffsetHeight,
        scale,
        scriptedScale,
        entityScaleToSize,
        use3dLocation,
        entityFaceObjectRef,
        baseAngleTowardsRef,
        locationBodyLine,
        hasFaceTarget,
        repeatCount,
        line: pending.node.line,
        endLine: pending.node.endLine ?? pending.node.line,
        resolvedX: first.x,
        resolvedY: first.y,
        resolvedZ: first.z,
        resolvedAngleDeg: first.angleDeg,
        instances,
        positionSource,
    };
}

// ─── Build Solar System ─────────────────────────────────────────────────────

function buildSolarSystem(
    key: string,
    nodes: PdxNode[],
    line: number,
    endLine: number,
    variables: Map<string, number>,
    ringWorlds?: Set<string>,
    megastructureBuildTypes?: ReadonlyMap<string, MegastructureBuildType>,
): SolarSystem {
    const displayName = strProp(nodes, 'name');
    const starClass = strProp(nodes, 'class') ?? '';
    const entity = strProp(nodes, 'entity');
    const usage = strProp(nodes, 'usage');
    const maxInstances = numProp(nodes, 'max_instances', variables);
    const spawnOdds = numProp(nodes, 'spawn_odds', variables);
    const preventAnomalies = strProp(nodes, 'prevent_anomalies') === 'yes';
    const scaledSpawnChance = numProp(nodes, 'scaled_spawn_chance', variables);
    const flags = parseFlags(nodes);

    // Asteroid belts
    const asteroidBelts: AsteroidBelt[] = [];
    for (const n of nodes) {
        if (n.key === 'asteroid_belt' && n.children) {
            const beltType = strProp(n.children, 'type') ?? 'rocky_asteroid_belt';
            const radius = numProp(n.children, 'radius', variables) ?? 0;
            asteroidBelts.push({ beltType, radius, line: n.line });
        }
    }

    // Collect top-level planet blocks, change_orbit commands, and system init_effects
    const bodies: CelestialBody[] = [];
    const bodyEffectCollector: RawBodyInitEffects[] = [];
    const systemInitEffects: PdxNode[] = [];
    let cumulativeOrbit = 0;
    let cumulativeAngle = 0;
    let lastChangeOrbitLine = -1;
    let lastChangeOrbitValue = 0;
    // Map: body index → the change_orbit line that precedes it
    const bodyChangeOrbitMap: { line: number; value: number }[] = [];

    for (const n of nodes) {
        if (n.key === 'change_orbit') {
            const delta = resolveChangeOrbitNode(n, variables);
            lastChangeOrbitLine = n.line;
            lastChangeOrbitValue = delta;
            cumulativeOrbit += delta;
            continue;
        }
        if (n.key === 'init_effect' && n.children) {
            systemInitEffects.push(...n.children);
            continue;
        }
        if (n.key === 'planet' && n.children) {
            const body = buildBody('planet', n.children, n.line, n.endLine ?? n.line, variables, bodyEffectCollector);

            // First planet with orbit_distance = 0 is the star
            const thisOrbitDist = resolveOrbitDistance(body.orbitDistance);
            if (bodies.length === 0 && thisOrbitDist === 0) {
                body.bodyType = 'star';
            }

            // Accumulate orbit (including count > 1 per-instance progression)
            const next = resolveBodySequenceItem(body, cumulativeOrbit, cumulativeAngle);
            cumulativeOrbit = next.cumulativeOrbit;
            cumulativeAngle = next.cumulativeAngle;

            // Resolve moons & sub-planets recursively
            resolveMoonsRecursive(body);
            resolveSubPlanetsRecursive(body);

            bodies.push(body);
            bodyChangeOrbitMap.push({ line: lastChangeOrbitLine, value: lastChangeOrbitValue });
        }
    }

    // ── 计算天体坐标与星系半径（对齐 4.6 CalculateRadius） ─────────────────
    const bodyCoords = new Map<CelestialBody, BodyCoord>();
    const maxOrbit = computeBodyWorldCoords(bodies, 0, 0, bodyCoords);
    const innerRadius = Math.max(SYSTEM_MIN_INNER_RADIUS, maxOrbit + SYSTEM_INNER_RADIUS_OFFSET);
    const outerRadius = innerRadius + SYSTEM_OUTER_RADIUS_OFFSET;
    const warningRadius = CELESTIAL_WARNING_COORDINATE_VALUE;

    // ── 扫描 init_effect 并解析巨构 / 环境物体 / 星基 / 舰队 / add_asteroid_belt ───────────
    const targetMap = new Map<string, BodyCoord>();
    const pendingMegas: PendingMega[] = [];
    const pendingAmbients: PendingAmbient[] = [];
    const pendingStarbases: PendingStarbase[] = [];
    const pendingFleets: PendingFleet[] = [];
    const effectHints: SystemEffectHint[] = [];

    for (const item of bodyEffectCollector) {
        scanInitEffectNodes(
            item.initEffectNodes,
            item.body,
            flags,
            asteroidBelts,
            variables,
            targetMap,
            bodyCoords,
            pendingMegas,
            pendingAmbients,
            pendingStarbases,
            pendingFleets,
            effectHints,
            1,
        );
    }
    if (systemInitEffects.length > 0) {
        scanInitEffectNodes(
            systemInitEffects,
            undefined,
            flags,
            asteroidBelts,
            variables,
            targetMap,
            bodyCoords,
            pendingMegas,
            pendingAmbients,
            pendingStarbases,
            pendingFleets,
            effectHints,
            1,
        );
    }

    const starBody = bodies.find(b => b.bodyType === 'star') ?? bodies[0];
    const starCoord: BodyCoord = (starBody && bodyCoords.get(starBody)) || { x: 0, y: 0, body: starBody };
    const megastructures: SystemMegastructure[] = [];
    for (const pm of pendingMegas) {
        const resolved = resolveMegastructure(pm, variables, targetMap, bodyCoords, starCoord, innerRadius, outerRadius, megastructureBuildTypes);
        if (resolved) megastructures.push(resolved);
    }
    const ambientObjects: SystemAmbientObject[] = [];
    for (const pa of pendingAmbients) {
        const resolved = resolveAmbientObject(pa, variables, targetMap, bodyCoords, starCoord, innerRadius);
        if (resolved) ambientObjects.push(resolved);
    }
    const starbases: SystemStarbase[] = [];
    for (const ps of pendingStarbases) {
        const ch = ps.node.children;
        if (!ch) continue;
        const baseCoord = (ps.contextBody && bodyCoords.get(ps.contextBody)) || starCoord;
        const modules = ch.filter(c => c.key === 'module' && c.value !== undefined).map(c => String(c.value));
        const buildings = ch.filter(c => c.key === 'building' && c.value !== undefined).map(c => String(c.value));
        starbases.push({
            name: strProp(ch, 'name'),
            size: strProp(ch, 'size'),
            owner: strProp(ch, 'owner'),
            modules,
            buildings,
            line: ps.node.line,
            endLine: ps.node.endLine ?? ps.node.line,
            resolvedX: baseCoord.x,
            resolvedY: baseCoord.y,
        });
    }
    const fleets: SystemFleet[] = [];
    for (const pf of pendingFleets) {
        const ch = pf.node.children;
        if (!ch) continue;
        const effectBlock = ch.find(c => c.key === 'effect' && c.children)?.children ?? ch;
        const locRef = strProp(effectBlock, 'location') ?? strProp(ch, 'location');
        const dist = numProp(effectBlock, 'distance', variables) ?? 0;
        const ang = numProp(effectBlock, 'angle', variables) ?? ((pf.node.line * 47) % 360);
        const locHit = lookupTargetCoord(locRef, targetMap, starCoord);
        const selfCoord = pf.contextBody ? bodyCoords.get(pf.contextBody) : undefined;
        const base = locHit?.coord ?? selfCoord ?? starCoord;
        const off = orbitalOffsetToWorld(dist, ang);
        const shipDesigns: string[] = [];
        const walkShips = (list: PdxNode[]) => {
            for (const item of list) {
                if (item.key === 'create_ship' && item.children) {
                    const d = strProp(item.children, 'design') ?? strProp(item.children, 'name');
                    if (d) shipDesigns.push(d);
                } else if (item.key === 'while' && item.children) {
                    const cnt = Math.min(20, Math.max(1, numProp(item.children, 'count', variables) ?? 1));
                    for (let k = 0; k < cnt; k++) walkShips(item.children);
                }
            }
        };
        walkShips(effectBlock);
        fleets.push({
            name: strProp(ch, 'name'),
            owner: strProp(effectBlock, 'owner') ?? strProp(ch, 'owner'),
            locationRef: locRef,
            shipDesigns: [...new Set(shipDesigns)],
            shipCount: shipDesigns.length,
            line: pf.node.line,
            endLine: pf.node.endLine ?? pf.node.line,
            resolvedX: base.x + off.x,
            resolvedY: base.y + off.y,
            positionSource: locHit ? locHit.source : selfCoord ? 'planet_scope' : 'system_star',
        });
    }

    // ── Post-process: detect ring world groups at all levels ──────────────
    groupRingWorlds(bodies, bodyChangeOrbitMap, ringWorlds);
    groupRingWorldsRecursive(bodies, ringWorlds);

    return {
        key,
        displayName,
        starClass,
        entity,
        flags,
        usage,
        maxInstances,
        spawnOdds,
        preventAnomalies,
        scaledSpawnChance,
        innerRadius,
        outerRadius,
        warningRadius,
        asteroidBelts,
        bodies,
        megastructures,
        ambientObjects,
        starbases: starbases.length > 0 ? starbases : undefined,
        fleets: fleets.length > 0 ? fleets : undefined,
        effectHints: effectHints.length > 0 ? effectHints : undefined,
        line,
        endLine,
    };
}

// ─── Ring World Grouping ────────────────────────────────────────────────────

const RING_CLASS_COLORS: Record<string, string> = {
    'pc_ringworld_habitable':        '#E0C060',
    'pc_ringworld_habitable_damaged':'#B09040',
    'pc_ringworld_tech':             '#A0A0A0',
    'pc_ringworld_tech_damaged':     '#808060',
    'pc_ringworld_seam':             '#909090',
    'pc_ringworld_seam_damaged':     '#707060',
    'pc_ringworld_shielded':         '#6080C0',
};

function isRingWorldClass(cls: string, ringWorlds?: Set<string>): boolean {
    if (ringWorlds && ringWorlds.has(cls)) return true;
    return cls.startsWith('pc_ringworld');
}

function getRingColor(cls: string): string {
    return RING_CLASS_COLORS[cls] ?? '#888888';
}

/**
 * Detect consecutive ring world segments at the same orbit and group them.
 * Ring segments: consecutive planets with pc_ringworld_* class at the same resolvedOrbitRadius.
 */
function groupRingWorlds(bodies: CelestialBody[], bodyChangeOrbitMap: { line: number; value: number }[], ringWorlds?: Set<string>): void {
    let i = 0;
    while (i < bodies.length) {
        // Skip non-ring bodies
         
        if (!isRingWorldClass(bodies[i]!.planetClass, ringWorlds)) { i++; continue; }

        // Start a potential ring group
        const groupStart = i;
         
        const orbitRadius = bodies[i]!.resolvedOrbitRadius;

        // Collect consecutive ring segments at same orbit radius (容差 1e-4 避免浮点累加拆组)
        while (i < bodies.length
            && isRingWorldClass(bodies[i]!.planetClass, ringWorlds)
            && Math.abs(bodies[i]!.resolvedOrbitRadius - orbitRadius) < 1e-4) {
            i++;
        }

        const groupEnd = i; // exclusive
        const groupSize = groupEnd - groupStart;

        // Need at least 2 segments to form a ring group
        if (groupSize < 2) continue;

        // 判断该组是否包含负角度（如堕落帝国首段 orbit_angle = -30）或跨缺口大角度（如远星事件 orbit_angle = 130）：
        // 若存在，按真实环段标准跨度 30° 以每段累计角度为中心排布，避免弧带塌陷或相互重叠；
        // 标准正步进环段则保持 [running - segAngle, running] 区间语义兼容既有测试与编辑器操作。
        const segAngles: number[] = [];
        let hasIrregularAngle = false;
        for (let j = groupStart; j < groupEnd; j++) {
            const body = bodies[j]!;
            const segAngle = resolveOrbitAngle(body.orbitAngle, body.line);
            segAngles.push(segAngle);
            if (segAngle <= 0 || segAngle > 60) hasIrregularAngle = true;
        }

        // Build ring segments with angular positions
        const segments: RingSegment[] = [];
        let runningAngle = bodies[groupStart]!.resolvedOrbitAngle;
        let totalAngle = 0;
        for (let j = groupStart; j < groupEnd; j++) {
            const body = bodies[j]!;
            const segAngle = segAngles[j - groupStart]!;
            if (j > groupStart) {
                runningAngle += segAngle;
            }
            const startAngle = hasIrregularAngle ? runningAngle - 15 : runningAngle - segAngle;
            const endAngle = hasIrregularAngle ? runningAngle + 15 : runningAngle;
            totalAngle += endAngle - startAngle;
            segments.push({
                line: body.line,
                endLine: body.endLine,
                planetClass: body.planetClass,
                name: body.name,
                ...(body.entity ? { entity: body.entity } : {}),
                startAngle,
                endAngle,
                color: getRingColor(body.planetClass),
            });
            body.isRingSegment = true;
        }

        // Get the change_orbit line that precedes this ring group
        const changeOrbitInfo = bodyChangeOrbitMap[groupStart];

        // Set ring group on the first segment (anchor)
         
        const anchorLine = bodies[groupStart]!.line;
        const ringGroup: RingGroup = {
            orbitRadius,
            segments,
            totalAngle,
            firstLine: anchorLine,
             
            lastEndLine: bodies[groupEnd - 1]!.endLine,
            changeOrbitLine: changeOrbitInfo?.line ?? -1,
            changeOrbitValue: changeOrbitInfo?.value ?? 0,
        };
         
        bodies[groupStart]!.ringGroup = ringGroup;
         
        bodies[groupStart]!.ringGroupAnchorLine = anchorLine;

        // Mark non-anchor segments as hidden, set anchor line
        for (let j = groupStart + 1; j < groupEnd; j++) {
             
            bodies[j]!.ringSegmentHidden = true;
             
            bodies[j]!.ringGroupAnchorLine = anchorLine;
        }
    }
}

// ─── Public API ─────────────────────────────────────────────────────────────

export function parseSolarSystemFile(
    content: string,
    ringWorlds?: Set<string>,
    megastructureBuildTypes?: ReadonlyMap<string, MegastructureBuildType>,
): SolarSystem[] {
    const tokens = tokenize(content);
    const parser = new PdxTokenParser(tokens, undefined, { preservePercent: false, logErrors: false });
    const rootNodes = parser.parse();
    const variables = extractScriptedVariables(rootNodes);
    // PdxTokenParser 会消费掉顶层 @var 声明并仅做单层文本内联；这里直接扫描顶层 token 补齐依赖变量供 @[ expr ] 求值
    let braceDepth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i]!;
        if (tok.type === TokenType.LBrace) { braceDepth++; continue; }
        if (tok.type === TokenType.RBrace) { braceDepth = Math.max(0, braceDepth - 1); continue; }
        if (
            braceDepth === 0
            && tok.value.startsWith('@')
            && tokens[i + 1]?.type === TokenType.Equals
            && tokens[i + 2]
        ) {
            const rawVal = tokens[i + 2]!.value.trim();
            if (rawVal.startsWith('@[')) {
                const calc = evalSimpleArithExpr(rawVal, variables);
                if (calc !== undefined) variables.set(tok.value, calc);
            } else {
                const num = parseFloat(rawVal);
                if (Number.isFinite(num)) variables.set(tok.value, num);
            }
            i += 2;
        }
    }

    const systems: SolarSystem[] = [];
    for (const node of rootNodes) {
        // Top-level blocks with children that contain 'planet' sub-blocks are solar systems
        if (node.children) {
            // Check if this block looks like a solar system (has planet children or class)
            const hasClass = node.children.some(c => c.key === 'class');
            const hasPlanet = node.children.some(c => c.key === 'planet');
            if (hasClass || hasPlanet) {
                systems.push(buildSolarSystem(node.key, node.children, node.line, node.endLine ?? node.line, variables, ringWorlds, megastructureBuildTypes));
            }
        }
    }

    return systems;
}

// Expose for property editing
export { resolveValue, resolveCount, toRelativeOrbitAngle };
