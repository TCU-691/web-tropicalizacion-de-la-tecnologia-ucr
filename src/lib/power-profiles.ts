export interface MultipleProfilesData {
  time: string[];
  profiles: Record<string, number[]>;
}

function* csvRows(text: string): Generator<string[]> {
  // Match quoted fields before unquoted fields so quoted commas and newlines stay together.
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
  let position = 0;
  let row: string[] = [];
  while (position < text.length || row.length > 0) {
    field.lastIndex = position;
    const match = field.exec(text);
    if (!match) throw new Error('El CSV contiene un campo con comillas inválidas');
    position = field.lastIndex;
    const [, quoted, unquoted, delimiter] = match;
    row.push(quoted === undefined ? unquoted : quoted.replaceAll('""', '"'));
    if (delimiter === ',') continue;
    if (row.length > 1 || row[0].trim()) yield row;
    row = [];
  }
}

export function parsePowerProfile(text: string) {
  const rows = csvRows(text.replace(/^\uFEFF/, ''));
  const header = rows.next().value ?? [];
  const timestamp = header.indexOf('timestamp');
  const powerColumn = header.indexOf('power');
  if (timestamp < 0 || powerColumn < 0) {
    throw new Error('El CSV debe contener las columnas timestamp y power');
  }

  const time: string[] = [];
  const power: number[] = [];
  for (const row of rows) {
    const date = row[timestamp];
    const value = row[powerColumn]?.trim() ?? '';
    const number = Number(value);
    if (row.length > header.length || !date?.trim() ||
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
        !Number.isFinite(number)) {
      throw new Error(`Datos inválidos en la fila ${time.length + 2}`);
    }
    time.push(date);
    power.push(number);
  }
  return { time, power };
}

export async function readPowerProfiles(files: readonly File[]): Promise<MultipleProfilesData> {
  let time: string[] = [];
  const profiles = new Map<string, number[]>();
  for (const [index, file] of files.entries()) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const profile = parsePowerProfile(text);
      if (index === 0) time = profile.time;
      profiles.set(file.name.replaceAll('.csv', ''), profile.power);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Error al leer el CSV';
      throw new Error(`${file.name}: ${detail}`);
    }
  }
  return { time, profiles: Object.fromEntries(profiles) };
}
