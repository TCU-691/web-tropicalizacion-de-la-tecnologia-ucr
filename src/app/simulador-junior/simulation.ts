import { simulateMicrogrid, type SimulationRequest } from "@/lib/microgrid";
import { parsePowerProfile } from "@/lib/power-profiles";
import type { CsvObject } from "./utils";

export function simulateGrid(objects: readonly CsvObject[], config: SimulationRequest["config"]) {
  const loads = objects.filter(({ nodeType }) => nodeType === "charge");
  const sources = objects.filter(({ nodeType }) => nodeType === "generator");
  if (!loads.length) throw new Error("Agregá al menos un nodo de carga al diagrama.");

  const cache = new Map<string, ReturnType<typeof parsePowerProfile>>();
  const read = (object: CsvObject) => {
    const cached = cache.get(object.id);
    if (cached) return cached;
    try {
      const profile = parsePowerProfile(object.raw);
      if (!profile.time.length) throw new Error("El CSV está vacío.");
      cache.set(object.id, profile);
      return profile;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Error al leer el CSV.";
      throw new Error(`${object.filename}: ${message}`);
    }
  };

  const { time } = read(loads[0]);
  const sum = (profiles: CsvObject[]) => {
    const total = time.map(() => 0);
    for (const object of profiles) {
      const profile = read(object);
      if (profile.time.length !== time.length || profile.time.some((date, i) => date !== time[i])) {
        throw new Error(`Los intervalos de ${object.filename} deben coincidir con los de ${loads[0].filename}.`);
      }
      profile.power.forEach((power, i) => { total[i] += power; });
    }
    return total;
  };

  return simulateMicrogrid({
    time,
    demand_kw: sum(loads),
    generation: { other: { perfiles: sum(sources) } },
    config,
  });
}
