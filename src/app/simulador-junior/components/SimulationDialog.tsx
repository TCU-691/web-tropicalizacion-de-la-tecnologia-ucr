import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { simulateGrid } from "../simulation";
import type { CsvObject } from "../utils";

const format = new Intl.NumberFormat("es-CR", { maximumFractionDigits: 3 });
const rowsPerPage = 25;

export default function SimulationDialog({ profiles, hasBattery }: { profiles: CsvObject[]; hasBattery: boolean }) {
  const [batteryEnabled, setBatteryEnabled] = useState(false);
  const [result, setResult] = useState<ReturnType<typeof simulateGrid> | null>(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);

  function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const generatorPower = Number(data.get("generator"));
    const capacity = Number(data.get("capacity"));
    const charge = Number(data.get("charge"));
    const discharge = Number(data.get("discharge"));
    setPage(0);
    setResult(null);
    setError("");
    try {
      if (batteryEnabled && (capacity <= 0 || charge <= 0 || discharge <= 0)) {
        throw new Error("La capacidad y las potencias de la batería deben ser mayores que cero.");
      }
      setResult(simulateGrid(profiles, {
        grid: data.get("grid") ? {} : null,
        generator: generatorPower > 0 ? { max_power_kw: generatorPower } : null,
        battery: batteryEnabled ? {
          capacity_kwh: capacity,
          charge_power_kw: charge,
          discharge_power_kw: discharge,
        } : null,
      }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "No se pudo ejecutar la simulación.");
    }
  }

  return (
    <Dialog onOpenChange={(open) => {
      if (open) {
        setBatteryEnabled(hasBattery);
      } else {
        setResult(null);
        setError("");
      }
    }}>
      <DialogTrigger asChild>
        <Button className="absolute right-4 top-4 z-10">Simular</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Simular microrred</DialogTitle>
          <DialogDescription>
            Se suman los perfiles de los nodos de carga y generación del lienzo.
            Los cables, buses e interruptores sirven para representar el diagrama.
            Configurá la batería agregada en este formulario.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={run} onChange={() => { setResult(null); setError(""); }}>
          <div className="flex flex-wrap gap-4">
            <Label className="flex items-center gap-2">
              <input type="checkbox" name="grid" defaultChecked /> Conectar a la red eléctrica
            </Label>
            <Label className="flex items-center gap-2">
              <input type="checkbox" checked={batteryEnabled} onChange={(e) => setBatteryEnabled(e.target.checked)} />
              Usar batería
            </Label>
          </div>
          <Label className="grid gap-2">
            Potencia máxima del generador de respaldo (kW)
            <Input name="generator" type="number" min="0" step="any" defaultValue="0" required />
          </Label>
          {batteryEnabled && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Label className="grid gap-2">
                Capacidad (kWh)
                <Input name="capacity" type="number" min="0" step="any" required />
              </Label>
              <Label className="grid gap-2">
                Potencia de carga (kW)
                <Input name="charge" type="number" min="0" step="any" required />
              </Label>
              <Label className="grid gap-2">
                Potencia de descarga (kW)
                <Input name="discharge" type="number" min="0" step="any" required />
              </Label>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" className="justify-self-start">Ejecutar simulación</Button>
        </form>
        {result && (
          <section className="grid gap-4" aria-label="Resultados de la simulación">
            <dl className="grid grid-cols-2 gap-3 rounded-md border p-3 sm:grid-cols-3">
              {([
                ["Demanda", result.summary.total_demand_kwh],
                ["Generación por perfiles", result.summary.total_renewables_kwh],
                ["Generación de respaldo", result.summary.total_generator_kwh],
                ["Importación", result.summary.total_grid_import_kwh],
                ["Exportación", result.summary.total_grid_export_kwh],
                ["Energía almacenada", result.summary.total_battery_charge_kwh],
                ["Descarga de batería", result.summary.total_battery_discharge_kwh],
                ["Demanda no cubierta", result.summary.total_unmet_kwh],
              ] as const).map(([label, energy]) => (
                <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="font-semibold">{format.format(energy)} kWh</dd>
                </div>
              ))}
            </dl>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="pb-2 text-left font-semibold">Potencia por intervalo (kW)</caption>
                <thead>
                  <tr className="border-b text-left">
                    {["Fecha", "Demanda", "Generación por perfiles", "Respaldo", "Importación", "Exportación", "Carga de batería", "Descarga de batería", "No cubierta"].map((label) => (
                      <th key={label} scope="col" className="p-2">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.time.slice(page * rowsPerPage, (page + 1) * rowsPerPage).map((date, row) => {
                    const i = page * rowsPerPage + row;
                    return (
                      <tr key={i} className="border-b">
                        <th scope="row" className="p-2 text-left font-normal">{date}</th>
                        {[
                          result.demand_kw[i], result.renewables_kw[i], result.generator_kw[i],
                          result.grid_import_kw[i], result.grid_export_kw[i], result.batt_charge_kw[i],
                          result.batt_discharge_kw[i], result.unmet_kw[i],
                        ].map((value, col) => (
                          <td key={col} className="p-2">{format.format(value)}</td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {result.time.length > rowsPerPage && (
              <div className="flex items-center justify-between gap-2">
                <Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</Button>
                <span>{page + 1} / {Math.ceil(result.time.length / rowsPerPage)}</span>
                <Button variant="outline" disabled={(page + 1) * rowsPerPage >= result.time.length} onClick={() => setPage(page + 1)}>Siguiente</Button>
              </div>
            )}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
