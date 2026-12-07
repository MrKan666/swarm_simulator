import type { ExperimentConfig } from '../types/experiment';

function canonicalize(item: unknown): unknown {
  if (Array.isArray(item)) return item.map(canonicalize);
  if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonicalize(child)]));
  return item;
}

export function stableCanonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export async function stableHash(value: unknown): Promise<string> {
  const text = stableCanonicalJson(value);
  if (!globalThis.crypto?.subtle) return `fallback-${text.length}-${text.charCodeAt(0) || 0}`;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((part) => part.toString(16).padStart(2, '0')).join('');
}

/** Hashes scientific inputs while excluding display/run identity fields. */
export async function experimentConfigHash(config: ExperimentConfig): Promise<string> {
  return stableHash(experimentScientificInputs(config));
}

function experimentScientificInputs(config: ExperimentConfig): Partial<ExperimentConfig> {
  const scientificInputs: Partial<ExperimentConfig> = { ...config };
  delete scientificInputs.id;
  delete scientificInputs.name;
  return scientificInputs;
}

/** Synchronous compatibility key for APIs, such as snapshot(), that cannot await Web Crypto. */
export function stableCompatibilityFingerprint(value: unknown): string {
  const text = stableCanonicalJson(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a32-${(hash >>> 0).toString(16).padStart(8, '0')}-${text.length}`;
}

export function experimentConfigCompatibilityFingerprint(config: ExperimentConfig): string {
  return stableCompatibilityFingerprint(experimentScientificInputs(config));
}
