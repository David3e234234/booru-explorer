import fs from 'fs';
import path from 'path';

// Lightweight zero-dependency .env loader for hosts whose panel does not allow
// adding custom environment variables (e.g. Pterodactyl / Wispbyte Node.js egg).
// Existing process.env values always take precedence over file entries.
export function parseEnvContent(content) {
  const result = {};
  if (typeof content !== 'string' || !content) return result;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = stripped.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = stripped.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = stripped.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx !== -1) value = value.slice(0, commentIdx).trim();
    }
    result[key] = value;
  }
  return result;
}

export function loadEnvFile(filePath = path.join(process.cwd(), '.env'), targetEnv = process.env) {
  try {
    if (!fs.existsSync(filePath)) return 0;
    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = parseEnvContent(content);
    let loaded = 0;
    for (const [key, value] of Object.entries(parsed)) {
      if (targetEnv[key] === undefined) {
        targetEnv[key] = value;
        loaded += 1;
      }
    }
    return loaded;
  } catch {
    return 0;
  }
}

// Auto-load root .env outside tests so test runs remain completely hermetic.
if (process.env.NODE_ENV !== 'test') {
  loadEnvFile();
}
