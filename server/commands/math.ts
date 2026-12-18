/**
 * Safe recursive-descent arithmetic parser without eval/Function.
 * Supports +, -, *, /, %, ^, parentheses, and decimal numbers.
 */
export function evaluateSafeMath(expression: string): number {
  const clean = expression.replace(/\s+/g, '');
  if (!clean || clean.length > 120) {
    throw new Error('المعادلة طويلة جداً أو فارغة.');
  }
  if (!/^[0-9+\-*/%^().]+$/.test(clean)) {
    throw new Error('تعبير رياضي غير صالح. يُسمح بالأرقام والعمليات الأساسية فقط.');
  }

  let pos = 0;

  function parseExpression(): number {
    let val = parseTerm();
    while (pos < clean.length && (clean[pos] === '+' || clean[pos] === '-')) {
      const op = clean[pos++];
      const right = parseTerm();
      val = op === '+' ? val + right : val - right;
    }
    return val;
  }

  function parseTerm(): number {
    let val = parsePower();
    while (pos < clean.length && (clean[pos] === '*' || clean[pos] === '/' || clean[pos] === '%')) {
      const op = clean[pos++];
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) {
        throw new Error('لا يمكن القسمة على صفر.');
      }
      if (op === '*') val *= right;
      else if (op === '/') val /= right;
      else val %= right;
    }
    return val;
  }

  function parsePower(): number {
    let base = parseUnary();
    if (pos < clean.length && clean[pos] === '^') {
      pos++;
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    if (clean[pos] === '+') {
      pos++;
      return parseUnary();
    }
    if (clean[pos] === '-') {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    if (clean[pos] === '(') {
      pos++;
      const val = parseExpression();
      if (clean[pos] !== ')') {
        throw new Error('قوس غير مغلق في المعادلة.');
      }
      pos++;
      return val;
    }
    const start = pos;
    let dots = 0;
    while (pos < clean.length && ((clean[pos] >= '0' && clean[pos] <= '9') || clean[pos] === '.')) {
      if (clean[pos] === '.') dots++;
      if (dots > 1) throw new Error('رقم عشري غير صالح.');
      pos++;
    }
    if (start === pos) {
      throw new Error('صيغة رياضية غير مكتملة.');
    }
    const num = Number.parseFloat(clean.slice(start, pos));
    if (!Number.isFinite(num)) {
      throw new Error('نتيجة حسابية غير صالحة.');
    }
    return num;
  }

  const result = parseExpression();
  if (pos !== clean.length || !Number.isFinite(result)) {
    throw new Error('تعذر تحليل المعادلة بالكامل.');
  }
  return Math.round(result * 1_000_000) / 1_000_000;
}
