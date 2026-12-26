const MAX_MATH_TOKENS = 64;

type MathToken =
    | { kind: 'num'; code: 0; value: number }
    | { kind: 'op'; code: 1 | 2 | 3 | 4 | 5; value: '+' | '-' | '*' | '/' | '%' }
    | { kind: 'lparen'; code: 6 }
    | { kind: 'rparen'; code: 7 }
    | { kind: 'labs'; code: 8 }
    | { kind: 'rabs'; code: 9 };

function isAsciiLetter(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return code >= 48 && code <= 57;
}

function isValidMathChar(ch: string): boolean {
    return isAsciiDigit(ch)
        || ch === '%' || ch === '(' || ch === ')' || ch === '*'
        || ch === '+' || ch === '-' || ch === '.' || ch === '/' || ch === '|';
}

function parseStrictMathNumber(text: string): number | undefined {
    if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return undefined;
    const value = Number(text);
    return Number.isFinite(value) ? value : undefined;
}

function opPrecedence(code: number): number {
    return code === 1 || code === 2 ? 1 : code === 3 || code === 4 || code === 5 ? 2 : 0;
}

/**
 * 严格对齐 Stellaris 4.6 `CReader::ParseAdvancedStatementWithVariables` + `NMathParser`：
 * 支持 `+ - * / %`、`(...)`、`|...|`（嵌套须用圆括号提升层级如 `|(|a| - b)|`）、
 * 全部空白字符与数字负号前缀（`-5`、`3 * -1`、`-var` 替换后为负）。
 * 除零/取模零/非法字符/`-(...)`/`--5`/`+5` 一律返回 undefined。
 */
export function evaluateMathExpression(
    expr: string,
    vars?: ReadonlyMap<string, number>,
    maxTokens = MAX_MATH_TOKENS,
): number | undefined {
    const trimmed = expr.trim();
    if (!trimmed) return undefined;

    // 1. 变量替换与字符集校验
    let mathText = '';
    for (let i = 0; i < trimmed.length;) {
        const ch = trimmed[i]!;
        if (isAsciiLetter(ch)) {
            if (!vars) return undefined;
            const start = i++;
            while (i < trimmed.length && (isAsciiLetter(trimmed[i]!) || isAsciiDigit(trimmed[i]!) || trimmed[i] === '_')) {
                i++;
            }
            const name = trimmed.slice(start, i);
            const value = vars.get(name);
            if (value === undefined || !Number.isFinite(value)) return undefined;
            mathText += String(value);
        } else if (isValidMathChar(ch)) {
            mathText += ch;
            i++;
        } else if (/\s/.test(ch)) {
            i++;
        } else {
            return undefined;
        }
    }
    if (!mathText) return undefined;

    // 2. 词法分析（对齐 `NMathParser` parenDepth / absStack 与 `-` 掩码 0x281）
    const tokens: MathToken[] = [];
    const absDepthStack: number[] = [];
    let parenDepth = 0;

    const readNumber = (leadingMinus: boolean, startIdx: number): number | undefined => {
        let i = leadingMinus ? startIdx + 1 : startIdx;
        const digitStart = i;
        while (i < mathText.length && (isAsciiDigit(mathText[i]!) || mathText[i] === '.')) i++;
        if (i === digitStart) return undefined;
        const num = parseStrictMathNumber(mathText.slice(startIdx, i));
        if (num === undefined) return undefined;
        tokens.push({ kind: 'num', code: 0, value: num });
        return i;
    };

    for (let i = 0; i < mathText.length;) {
        if (tokens.length >= maxTokens) return undefined;
        const ch = mathText[i]!;
        if (ch === '+') {
            tokens.push({ kind: 'op', code: 1, value: '+' });
            i++;
        } else if (ch === '*') {
            tokens.push({ kind: 'op', code: 3, value: '*' });
            i++;
        } else if (ch === '/') {
            tokens.push({ kind: 'op', code: 4, value: '/' });
            i++;
        } else if (ch === '%') {
            tokens.push({ kind: 'op', code: 5, value: '%' });
            i++;
        } else if (ch === '(') {
            tokens.push({ kind: 'lparen', code: 6 });
            parenDepth++;
            i++;
        } else if (ch === ')') {
            if (parenDepth === 0) return undefined;
            tokens.push({ kind: 'rparen', code: 7 });
            parenDepth--;
            i++;
        } else if (ch === '-') {
            const prev = tokens.length === 0 ? -1 : tokens[tokens.length - 1]!.code;
            if (prev === 0 || prev === 7 || prev === 9) {
                tokens.push({ kind: 'op', code: 2, value: '-' });
                i++;
            } else {
                const next = readNumber(true, i);
                if (next === undefined) return undefined;
                i = next;
            }
        } else if (ch === '|') {
            const top = absDepthStack.length === 0 ? -1 : absDepthStack[absDepthStack.length - 1]!;
            if (absDepthStack.length === 0 || top < parenDepth) {
                tokens.push({ kind: 'labs', code: 8 });
                absDepthStack.push(parenDepth);
                i++;
            } else if (top === parenDepth) {
                tokens.push({ kind: 'rabs', code: 9 });
                absDepthStack.pop();
                i++;
            } else {
                return undefined;
            }
        } else if (isAsciiDigit(ch) || ch === '.') {
            const next = readNumber(false, i);
            if (next === undefined) return undefined;
            i = next;
        } else {
            return undefined;
        }
    }
    if (tokens.length === 0 || parenDepth !== 0 || absDepthStack.length !== 0) return undefined;

    // 3. 调度场转 RPN 并求值
    const output: MathToken[] = [];
    const opStack: MathToken[] = [];
    for (const token of tokens) {
        if (token.kind === 'num') {
            output.push(token);
        } else if (token.kind === 'op') {
            while (opStack.length > 0 && opStack[opStack.length - 1]!.kind === 'op' && opPrecedence(opStack[opStack.length - 1]!.code) >= opPrecedence(token.code)) {
                output.push(opStack.pop()!);
            }
            opStack.push(token);
        } else if (token.kind === 'lparen' || token.kind === 'labs') {
            opStack.push(token);
        } else if (token.kind === 'rparen') {
            let found = false;
            while (opStack.length > 0 && !found) {
                const top = opStack.pop()!;
                if (top.kind === 'lparen') found = true;
                else output.push(top);
            }
            if (!found) return undefined;
        } else {
            let found = false;
            while (opStack.length > 0 && !found) {
                const top = opStack.pop()!;
                if (top.kind === 'labs') {
                    found = true;
                    output.push({ kind: 'labs', code: 8 });
                } else {
                    output.push(top);
                }
            }
            if (!found) return undefined;
        }
    }
    while (opStack.length > 0) {
        const top = opStack.pop()!;
        if (top.kind === 'lparen' || top.kind === 'labs') return undefined;
        output.push(top);
    }

    const values: number[] = [];
    for (const token of output) {
        if (token.kind === 'num') {
            values.push(token.value);
        } else if (token.kind === 'labs') {
            if (values.length < 1) return undefined;
            values.push(Math.abs(values.pop()!));
        } else if (token.kind === 'op') {
            if (values.length < 2) return undefined;
            const right = values.pop()!;
            const left = values.pop()!;
            let next: number;
            if (token.value === '+') next = left + right;
            else if (token.value === '-') next = left - right;
            else if (token.value === '*') next = left * right;
            else if (token.value === '/') {
                if (right === 0) return undefined;
                next = left / right;
            } else {
                if (right === 0) return undefined;
                next = left % right;
            }
            if (!Number.isFinite(next)) return undefined;
            values.push(next);
        } else {
            return undefined;
        }
    }
    return values.length === 1 ? values[0] : undefined;
}

export function safeEval(expr: string): number {
    return evaluateMathExpression(expr) ?? Number.NaN;
}