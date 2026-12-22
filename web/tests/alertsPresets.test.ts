import { describe, expect, it } from 'vitest';
import {
  ALERT_PRESETS_STORAGE_KEY,
  BUILTIN_ALERT_PRESETS,
  DEFAULT_ALERT_RULES,
  MAX_USER_PRESETS,
  deleteUserPreset,
  loadUserPresets,
  parseUserPresets,
  presetNameError,
  rulesEqual,
  saveUserPresets,
  upsertUserPreset,
} from '../src/lib/alerts';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

describe('alert presets', () => {
  it('ships built-in presets with valid clamped rules', () => {
    expect(BUILTIN_ALERT_PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(BUILTIN_ALERT_PRESETS[0].rules).toEqual(DEFAULT_ALERT_RULES);
    expect(BUILTIN_ALERT_PRESETS.every((preset) => preset.builtin)).toBe(true);
    expect(BUILTIN_ALERT_PRESETS.every((preset) => preset.id && preset.name)).toBe(true);
    const ids = BUILTIN_ALERT_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('parses stored user presets and drops malformed entries or duplicates', () => {
    expect(parseUserPresets(null)).toEqual([]);
    expect(parseUserPresets('nope')).toEqual([]);
    expect(parseUserPresets('{}')).toEqual([]);
    const raw = JSON.stringify([
      { name: 'Night shift', rules: { ...DEFAULT_ALERT_RULES, zThreshold: 4.2 } },
      { name: 'night shift', rules: { ...DEFAULT_ALERT_RULES, zThreshold: 9 } },
      { name: '', rules: DEFAULT_ALERT_RULES },
      { name: 'Outage watch', rules: { zThreshold: 99, staleSeconds: 1, anomalyEnabled: false } },
      null,
    ]);
    const parsed = parseUserPresets(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ id: 'user:night-shift', name: 'Night shift', builtin: false });
    expect(parsed[0].rules.zThreshold).toBe(4.2);
    expect(parsed[1].rules.zThreshold).toBe(10);
    expect(parsed[1].rules.staleSeconds).toBe(60);
    expect(parsed[1].rules.anomalyEnabled).toBe(false);
  });

  it('loads and saves through storage with fallbacks', () => {
    const storage = memoryStorage();
    expect(loadUserPresets(storage)).toEqual([]);
    expect(loadUserPresets(null)).toEqual([]);
    const presets = upsertUserPreset(BUILTIN_ALERT_PRESETS, 'My rules', { ...DEFAULT_ALERT_RULES, zThreshold: 4 });
    saveUserPresets(storage, presets);
    const stored = JSON.parse(storage.data.get(ALERT_PRESETS_STORAGE_KEY)!);
    expect(stored).toHaveLength(1);
    expect(loadUserPresets(storage)).toHaveLength(1);
    expect(loadUserPresets(storage)[0].name).toBe('My rules');
  });

  it('validates preset names', () => {
    const presets = upsertUserPreset(BUILTIN_ALERT_PRESETS, 'Night shift', DEFAULT_ALERT_RULES);
    expect(presetNameError('', presets)).toBe('ENTER A PRESET NAME');
    expect(presetNameError('x'.repeat(41), presets)).toBe('NAME TOO LONG (40 CHARS MAX)');
    expect(presetNameError('night SHIFT', presets)).toBe('NAME ALREADY EXISTS');
    expect(presetNameError('Weekend', presets)).toBeNull();
  });

  it('replaces a user preset with the same name and keeps built-ins first', () => {
    let presets = upsertUserPreset(BUILTIN_ALERT_PRESETS, 'Night shift', { ...DEFAULT_ALERT_RULES, zThreshold: 4 });
    presets = upsertUserPreset(presets, 'Night Shift', { ...DEFAULT_ALERT_RULES, zThreshold: 5 });
    const users = presets.filter((preset) => !preset.builtin);
    expect(users).toHaveLength(1);
    expect(users[0].rules.zThreshold).toBe(5);
    expect(presets.filter((preset) => preset.builtin)).toHaveLength(BUILTIN_ALERT_PRESETS.length);
  });

  it('caps the number of user presets', () => {
    let presets = [...BUILTIN_ALERT_PRESETS];
    for (let i = 0; i < MAX_USER_PRESETS + 5; i += 1) {
      presets = upsertUserPreset(presets, `Preset ${i}`, DEFAULT_ALERT_RULES);
    }
    const users = presets.filter((preset) => !preset.builtin);
    expect(users.length).toBe(MAX_USER_PRESETS);
    expect(presetNameError('One more', presets)).toBe('PRESET LIMIT REACHED (16)');
  });

  it('deletes only user presets', () => {
    const presets = upsertUserPreset(BUILTIN_ALERT_PRESETS, 'Mine', DEFAULT_ALERT_RULES);
    const userId = presets.find((preset) => !preset.builtin)!.id;
    expect(deleteUserPreset(presets, userId).some((preset) => preset.id === userId)).toBe(false);
    expect(deleteUserPreset(presets, BUILTIN_ALERT_PRESETS[0].id)).toHaveLength(presets.length);
  });

  it('compares rule sets on every field', () => {
    expect(rulesEqual(DEFAULT_ALERT_RULES, { ...DEFAULT_ALERT_RULES })).toBe(true);
    expect(rulesEqual(DEFAULT_ALERT_RULES, { ...DEFAULT_ALERT_RULES, zThreshold: 4 })).toBe(false);
    expect(rulesEqual(DEFAULT_ALERT_RULES, { ...DEFAULT_ALERT_RULES, outageEnabled: false })).toBe(false);
  });
});
