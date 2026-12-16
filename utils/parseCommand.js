/**
 * Parse command metadata (name/version/author/description/category/role/aliases)
 * from a bot command's config block without executing the code.
 */

function extractConfigBlock(src) {
  const idx = src.search(/\bconfig\s*[:=]\s*\{/);
  if (idx === -1) return src.slice(0, 4000);
  const start = src.indexOf('{', idx);
  let depth = 0;
  let inStr = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') inStr = c;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return src.slice(start);
}

function strField(block, key) {
  const re = new RegExp(`\\b${key}\\s*:\\s*(?:"([^"]*)"|'([^']*)'|\`([^\`]*)\`)`);
  const m = block.match(re);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3] ?? '').trim() || null;
}

function parseCommandMetadata(code) {
  if (!code || typeof code !== 'string') return {};
  const block = extractConfigBlock(code);

  let description =
    strField(block, 'shortDescription') ||
    strField(block, 'description') ||
    null;
  // description may be an object { en: "..." }
  if (!description) {
    const m = block.match(/\b(?:shortDescription|description)\s*:\s*\{[^}]*?\ben\s*:\s*(?:"([^"]*)"|'([^']*)')/);
    if (m) description = (m[1] ?? m[2] ?? '').trim() || null;
  }

  const roleMatch = block.match(/\brole\s*:\s*(\d+)/);
  const aliasMatch = block.match(/\baliases\s*:\s*\[([^\]]*)\]/);
  const aliases = aliasMatch
    ? [...aliasMatch[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1])
    : [];

  return {
    name: strField(block, 'name'),
    version: strField(block, 'version'),
    author: strField(block, 'author') || strField(block, 'credits'),
    category: strField(block, 'category'),
    description,
    role: roleMatch ? parseInt(roleMatch[1], 10) : null,
    aliases,
  };
}

function isValidJs(code) {
  try {
    // Syntax check only; never executed.
    new Function(code);
    return { valid: true };
  } catch (e) {
    // Top-level return / import syntax can fail Function check; accept
    // obvious ESM import/export by retrying with those lines stripped.
    if (/^\s*(import|export)\s/m.test(code)) {
      try {
        new Function(code.replace(/^\s*(import|export)[^\n]*$/gm, ''));
        return { valid: true };
      } catch (_) {}
    }
    return { valid: false, error: e.message };
  }
}

module.exports = { parseCommandMetadata, isValidJs, extractConfigBlock };
