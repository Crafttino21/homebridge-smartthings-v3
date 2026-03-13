# homebridge-smartthings-v3

Homebridge Dynamic Platform Plugin fuer Samsung SmartThings auf Basis eines Personal Access Tokens (PAT).

## Features

- Laedt SmartThings Geraete ueber `GET /v1/devices`
- Aktualisiert Status ueber `GET /v1/devices/{id}/status`
- Schaltet Geraete ueber `POST /v1/devices/{id}/commands`
- Unterstuetzte Typen:
  - Switch / Outlet / Lightbulb (inkl. Brightness bei `switchLevel`)
  - Lock
  - Contact, Motion, Temperature, Humidity, Water Sensor

## Voraussetzungen

- Homebridge `>= 1.8.0`
- Node.js `>= 18`
- SmartThings PAT mit Scope `Devices` Read/Write

## Beispiel-Konfiguration

```json
{
  "platforms": [
    {
      "platform": "SmartThingsPATPlatform",
      "name": "SmartThings",
      "token": "dein_samsung_pat",
      "refreshInterval": 60,
      "debug": false
    }
  ]
}
```

Du kannst den Token statt im JSON auch als Umgebungsvariable setzen:

```bash
SMARTTHINGS_TOKEN=dein_samsung_pat
```

## Notizen

- Wenn `includeDeviceIds` gesetzt ist, werden nur diese Geraete in Homebridge angelegt.
- Ohne Filter werden alle ueber den PAT sichtbaren Geraete geladen.
