# Autorizaciones de actuación sobre equipos reales (R1, R2)

Proxffic **solo actúa sobre la simulación**. Cualquier conector con equipos reales
(reguladores semafóricos, paneles PMV, señalización portuaria) necesita una autorización
expresa de la autoridad competente; sin ella el servidor se niega a arrancar el conector y lo
registra (`server/compliance/actuation.ts`).

| Autoridad competente | Ámbito |
|----------------------|--------|
| Ajuntament de Palma | Semáforos y paneles urbanos |
| Consell de Mallorca | Carreteras Ma- |
| DGT | Paneles y gestión en vías de su competencia |
| Ports de Balears | Accesos y tráfico portuario |

## Plantilla (`ACTUATION_AUTHORISATIONS` = ruta a un JSON)

```json
[
  {
    "connector": "id-del-conector",
    "authority": "Ajuntament de Palma",
    "deviceIds": ["ids de los cruces o paneles autorizados"],
    "resolutionRef": "[REFERENCIA DE LA RESOLUCIÓN — pendiente]",
    "validFrom": "AAAA-MM-DD",
    "validTo": "AAAA-MM-DD"
  }
]
```

Reglas: la autoridad debe ser una de las anteriores, el alcance de dispositivos no puede estar
vacío, la referencia de la resolución es obligatoria y la fecha actual debe estar dentro del
periodo de validez. Un conector autorizado solo recibe acciones sobre los dispositivos de su
alcance. Toda acción queda en el registro de auditoría encadenado (R4).
