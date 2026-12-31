import { tokenize, TokenType, type Token } from './pdxTokenizer';

export interface AnimationStateMachineTransition {
    name: string;
    behavioralState: string;
    transitionInterval?: number;
    line: number;
}

export interface AnimationTimeline {
    name: string;
    animation?: string;
    duration?: number;
    boundaryBehavior?: string;
    startTimeOffset?: number;
    playbackRate?: number;
    layer?: number;
    events: string[];
    unknownFields: string[];
}

export interface AnimationBehavioralState {
    name: string;
    timelines: string[];
    transitions: AnimationStateMachineTransition[];
}

export interface AnimationStartingTimeline {
    onEnter: string[];
    boundaryBehavior?: string;
    startTimeOffset?: number;
    playbackRate?: number;
    layer?: number;
}

export interface AnimationStateMachine {
    globalVariables: string[];
    localVariables: string[];
    behavioralStates: AnimationBehavioralState[];
    events: AnimationStateMachineTransition[];
    timelines: AnimationTimeline[];
    startingTimeline?: AnimationStartingTimeline;
    diagnostics: Array<{ severity: 'warning'; line: number; message: string }>;
}

interface ScriptNode {
    key?: string;
    scalar?: string;
    children?: ScriptNode[];
    line: number;
}

function unquote(value: string): string {
    return value.replace(/^"|"$/g, '');
}

function numberValue(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    const parsed = Number.parseFloat(value.replace(/%$/, ''));
    return Number.isFinite(parsed) ? parsed : undefined;
}

function parseNodes(tokens: Token[], start: number, text: string, diagnostics: AnimationStateMachine['diagnostics']) {
    let pos = start;
    const nodes: ScriptNode[] = [];
    const peek = () => tokens[pos];
    const advance = () => tokens[pos++]!;
    while (peek() && peek()!.type !== TokenType.EOF && peek()!.type !== TokenType.RBrace) {
        const keyToken = advance();
        if (peek()?.value === '=') {
            advance();
            if (peek()?.type === TokenType.LBrace) {
                const open = advance();
                const child = parseNodes(tokens, pos, text, diagnostics);
                pos = child.pos;
                if (peek()?.type === TokenType.RBrace) advance();
                else diagnostics.push({ severity: 'warning', line: open.line, message: `Unterminated animation block "${keyToken.value}".` });
                nodes.push({ key: unquote(keyToken.value), children: child.nodes, line: keyToken.line });
            } else if (peek() && peek()!.type !== TokenType.EOF) {
                const value = advance();
                nodes.push({ key: unquote(keyToken.value), scalar: unquote(value.value), line: keyToken.line });
            } else {
                diagnostics.push({ severity: 'warning', line: keyToken.line, message: `Missing value for "${keyToken.value}".` });
                nodes.push({ key: unquote(keyToken.value), line: keyToken.line });
            }
        } else {
            nodes.push({ scalar: unquote(keyToken.value), line: keyToken.line });
        }
    }
    return { nodes, pos };
}

function findNode(nodes: ScriptNode[] | undefined, key: string): ScriptNode | undefined {
    return nodes?.find(node => node.key === key);
}

function scalarOf(nodes: ScriptNode[] | undefined, key: string): string | undefined {
    return findNode(nodes, key)?.scalar;
}

function collectNodes(nodes: ScriptNode[] | undefined, key: string): ScriptNode[] {
    const out: ScriptNode[] = [];
    const visit = (items: ScriptNode[] | undefined) => {
        for (const node of items ?? []) {
            if (node.key === key) out.push(node);
            visit(node.children);
        }
    };
    visit(nodes);
    return out;
}

function transitionsFrom(nodes: ScriptNode[] | undefined): AnimationStateMachineTransition[] {
    return collectNodes(nodes, 'behavioral_state_transition').map(node => ({
        name: scalarOf(node.children, 'name') ?? '',
        behavioralState: scalarOf(node.children, 'behavioral_state') ?? '',
        transitionInterval: numberValue(scalarOf(node.children, 'transition_interval')),
        line: node.line,
    }));
}

function directStringValues(node: ScriptNode | undefined): string[] {
    return (node?.children ?? []).filter(child => child.scalar !== undefined).map(child => child.scalar!);
}

/**
 * Parse Stellaris `.animsm` editor-side animation state-machine text.
 * Behavioral states map layers to timelines; timelines map to `.anim` animation
 * names and transition events. These files are not referenced by the shipped
 * game scripts, so this is an inspection model and does not execute a state machine.
 */
export function parseAnimationStateMachine(text: string): AnimationStateMachine {
    const diagnostics: AnimationStateMachine['diagnostics'] = [];
    const tokens = tokenize(text);
    const parsed = parseNodes(tokens, 0, text, diagnostics);
    if (tokens[parsed.pos]?.type === TokenType.RBrace) {
        diagnostics.push({ severity: 'warning', line: tokens[parsed.pos]!.line, message: 'Unexpected closing brace at animation state-machine root.' });
    }
    const root = parsed.nodes;
    const variables = (key: string) => (findNode(root, key)?.children ?? []).flatMap(node => node.key ? [node.key] : []);
    const timelineName = (node: ScriptNode) => scalarOf(node.children, 'timeline') ?? '';
    const behavioralStates = (findNode(root, 'behavioral_states')?.children ?? []).filter(node => node.key).map(node => ({
        name: node.key!,
        timelines: collectNodes(node.children, 'timeline_layer').map(timelineName).filter(Boolean),
        transitions: transitionsFrom(node.children),
    }));
    const timelines = (findNode(root, 'timelines')?.children ?? []).filter(node => node.key).map(node => {
        const known = new Set(['animation', 'duration', 'boundary_behavior', 'starttime_offset', 'playback_rate', 'layer', 'events']);
        return {
            name: node.key!,
            animation: scalarOf(node.children, 'animation'),
            duration: numberValue(scalarOf(node.children, 'duration')),
            boundaryBehavior: scalarOf(node.children, 'boundary_behavior'),
            startTimeOffset: numberValue(scalarOf(node.children, 'starttime_offset')),
            playbackRate: numberValue(scalarOf(node.children, 'playback_rate')),
            layer: numberValue(scalarOf(node.children, 'layer')),
            events: directStringValues(findNode(node.children, 'events')),
            unknownFields: (node.children ?? []).flatMap(child => child.key && !known.has(child.key) ? [child.key] : []),
        };
    });
    const starting = findNode(root, 'starting_timeline');
    return {
        globalVariables: variables('global_variables'),
        localVariables: variables('local_variables'),
        behavioralStates,
        events: transitionsFrom(findNode(root, 'events')?.children),
        timelines,
        startingTimeline: starting ? {
            onEnter: directStringValues(findNode(starting.children, 'on_enter')),
            boundaryBehavior: scalarOf(starting.children, 'boundary_behavior'),
            startTimeOffset: numberValue(scalarOf(starting.children, 'starttime_offset')),
            playbackRate: numberValue(scalarOf(starting.children, 'playback_rate')),
            layer: numberValue(scalarOf(starting.children, 'layer')),
        } : undefined,
        diagnostics,
    };
}
