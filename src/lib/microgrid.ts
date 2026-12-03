import { z } from 'zod';

const nonnegative = z.number().finite().nonnegative();
const percentage = nonnegative.max(100);
const efficiency = z.number().positive().max(1).default(0.95);
const profile = z.array(z.number().finite());
const grid = z.object({
  allow_import: z.boolean().default(true),
  allow_export: z.boolean().default(true),
  import_tariff_per_kwh: nonnegative.default(0.15),
  export_tariff_per_kwh: nonnegative.default(0.05),
  import_limit_kw: nonnegative.nullish(),
  export_limit_kw: nonnegative.nullish(),
  priority: z.string().default('after_gen'),
});

const requestSchema = z.object({
  time: z.array(z.string()),
  demand_kw: profile,
  generation: z.object({
    pv: profile.nullish(),
    wind: profile.nullish(),
    other: z.record(profile).nullish(),
  }).nullish(),
  config: z.object({
    battery: z.object({
      capacity_kwh: nonnegative.positive(),
      soc_init_pct: percentage.default(50),
      soc_min_pct: nonnegative.lt(100).default(10),
      soc_max_pct: percentage.positive().default(95),
      charge_power_kw: nonnegative.positive(),
      discharge_power_kw: nonnegative.positive(),
      charge_efficiency: efficiency,
      discharge_efficiency: efficiency,
    }).nullish(),
    generator: z.object({
      enabled: z.boolean().default(true),
      max_power_kw: nonnegative.default(0),
      min_loading_pct: nonnegative.max(1).default(0.2),
      fuel_l_per_kwh: nonnegative.default(0.27),
      variable_cost_per_kwh: nonnegative.default(0),
      co2_kg_per_kwh: nonnegative.default(0),
    }).nullish(),
    grid: grid.nullable().default({}),
    step_minutes: z.number().int().positive().nullish(),
  }),
});

export type SimulationRequest = z.input<typeof requestSchema>;

function inferStepMinutes(time: string[]) {
  if (time.length < 2) return 60;
  // Interpret timestamps without offsets independently of the browser's time zone.
  const parse = (value: string) => {
    const iso = value.replace(' ', 'T');
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(iso)) {
      return NaN;
    }
    return Date.parse(iso.includes('T') && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso + 'Z' : iso);
  };
  // Python falls back when subtracting an offset-aware and a naive timestamp.
  const hasOffset = (value: string) => /[+-]\d{2}:?\d{2}$/.test(value);
  if (hasOffset(time[0]) !== hasOffset(time[1])) return 60;
  const minutes = (parse(time[1]) - parse(time[0])) / 60000;
  if (!Number.isFinite(minutes)) return 60;
  const whole = Math.floor(minutes);
  const rounded = minutes - whole === 0.5 && whole % 2 === 0 ? whole : Math.round(minutes);
  return Math.max(rounded, 1);
}

export function simulateMicrogrid(input: SimulationRequest) {
  const { time, demand_kw, generation, config } = requestSchema.parse(input);
  if (time.length !== demand_kw.length) {
    throw new Error('Length of demand_kw must match length of time');
  }
  const hours = (config.step_minutes ?? inferStepMinutes(time)) / 60;
  const { battery, generator, grid } = config;
  const pv = generation?.pv?.length ? generation.pv : time.map(() => 0);
  const wind = generation?.wind?.length ? generation.wind : time.map(() => 0);
  const other = Object.values(generation?.other ?? {});
  const capacity = battery?.capacity_kwh ?? 0;
  const minimum = capacity * ((battery?.soc_min_pct ?? 0) / 100);
  const maximum = capacity * ((battery?.soc_max_pct ?? 0) / 100);
  let stored = capacity * ((battery?.soc_init_pct ?? 0) / 100);
  let storedCharge = 0;
  let demandSum = 0;
  let unmetSteps = 0;

  const result = {
    time, demand_kw, pv_kw: pv, wind_kw: wind,
    renewables_kw: [] as number[],
    batt_charge_kw: [] as number[],
    batt_discharge_kw: [] as number[],
    batt_soc_pct: [] as number[],
    generator_kw: [] as number[],
    grid_import_kw: [] as number[],
    grid_export_kw: [] as number[],
    unmet_kw: [] as number[],
    curtailed_kw: [] as number[],
  };
  const summary = {
    total_demand_kwh: 0,
    total_pv_kwh: 0,
    total_wind_kwh: 0,
    total_renewables_kwh: 0,
    total_battery_charge_kwh: 0,
    total_battery_discharge_kwh: 0,
    total_generator_kwh: 0,
    total_grid_import_kwh: 0,
    total_grid_export_kwh: 0,
    total_unmet_kwh: 0,
    total_curtailed_kwh: 0,
    lolp_pct: 0,
    cost_import: 0,
    revenue_export: 0,
    cost_generator: 0,
    total_cost: 0,
    total_co2_kg: 0,
  };
  const importPower = (need: number) =>
    grid?.allow_import ? Math.min(need, grid.import_limit_kw ?? need) : 0;

  for (const [index, demand] of demand_kw.entries()) {
    const solar = pv[index] ?? 0;
    const windPower = wind[index] ?? 0;
    const otherPower = other.reduce((sum, values) => sum + (values[index] ?? 0), 0);
    const renewable = solar + windPower + otherPower;
    const net = renewable - demand;
    let surplus = Math.max(net, 0);
    let deficit = Math.max(-net, 0);
    let charge = 0;
    let discharge = 0;
    let generated = 0;
    let imported = 0;

    if (battery && surplus > 0) {
      const room = Math.max(0, maximum - stored);
      charge = Math.min(surplus, battery.charge_power_kw, room / (battery.charge_efficiency * hours));
      const energy = charge * hours * battery.charge_efficiency;
      stored = Math.min(stored + energy, maximum);
      storedCharge += energy;
      surplus -= charge;
    }
    if (battery && deficit > 0) {
      const available = Math.max(0, stored - minimum);
      discharge = Math.min(deficit, battery.discharge_power_kw, available * battery.discharge_efficiency / hours);
      stored = Math.max(stored - discharge * hours / battery.discharge_efficiency, minimum);
      deficit -= discharge;
    }
    if (grid?.priority === 'before_gen') {
      imported = importPower(deficit);
      deficit -= imported;
    }
    if (generator?.enabled && deficit > 0) {
      generated = Math.max(
        Math.min(deficit, generator.max_power_kw),
        generator.min_loading_pct * generator.max_power_kw,
      );
      surplus += Math.max(0, generated - deficit);
      deficit -= Math.min(deficit, generated);
    }
    if (grid?.priority !== 'before_gen') {
      imported = importPower(deficit);
      deficit -= imported;
    }
    const exported = grid?.allow_export ? Math.min(surplus, grid.export_limit_kw ?? surplus) : 0;
    const curtailed = surplus - exported;

    result.renewables_kw.push(renewable);
    result.batt_charge_kw.push(charge);
    result.batt_discharge_kw.push(discharge);
    result.batt_soc_pct.push(capacity ? Math.max(0, Math.min(100, 100 * (stored / capacity))) : 0);
    result.generator_kw.push(generated);
    result.grid_import_kw.push(imported);
    result.grid_export_kw.push(exported);
    result.unmet_kw.push(deficit);
    result.curtailed_kw.push(curtailed);

    demandSum += demand;
    if (deficit > 1e-6) unmetSteps++;
    summary.total_pv_kwh += solar * hours;
    summary.total_wind_kwh += windPower * hours;
    summary.total_renewables_kwh += renewable * hours;
    summary.total_battery_discharge_kwh += discharge * hours;
    summary.total_generator_kwh += generated * hours;
    summary.total_grid_import_kwh += imported * hours;
    summary.total_grid_export_kwh += exported * hours;
    summary.total_unmet_kwh += deficit * hours;
    summary.total_curtailed_kwh += curtailed * hours;
    summary.cost_import += imported * hours * (grid?.import_tariff_per_kwh ?? 0);
    summary.revenue_export += exported * hours * (grid?.export_tariff_per_kwh ?? 0);
    summary.cost_generator += generated * hours * (generator?.variable_cost_per_kwh ?? 0);
    summary.total_co2_kg += generated * hours * (generator?.co2_kg_per_kwh ?? 0);
  }
  summary.total_demand_kwh = demandSum * hours;
  summary.total_battery_charge_kwh = storedCharge;
  summary.lolp_pct = time.length ? 100 * (unmetSteps / time.length) : 0;
  summary.total_cost = summary.cost_import - summary.revenue_export + summary.cost_generator;
  return { ...result, summary };
}
