# matterbridge-miot-vacuum

[![npm](https://img.shields.io/npm/v/matterbridge-miot-vacuum)](https://www.npmjs.com/package/matterbridge-miot-vacuum)

A [Matterbridge](https://github.com/Luligu/matterbridge) plugin that brings a robot vacuum from Home Assistant to Apple Home as a full **Matter robot vacuum**: with rooms, cleaning modes, pause, errors and battery.

I built it for my own robot, a JONR P20 Pro connected through the [Xiaomi Miot](https://github.com/al-one/hass-xiaomi-miot) integration. Everything about the home (entities, rooms, scripts) is configuration, everything about the robot model is one profile file.

```mermaid
flowchart LR
    A["Apple Home<br/>iPhone, Siri, automations"]
    subgraph M["Matterbridge"]
        P["matterbridge-miot-vacuum<br/>its own Matter node"]
    end
    H["Home Assistant<br/>with Xiaomi Miot"]
    R["Robot vacuum"]
    A -- "rooms, mode, start, pause" --> P
    P -- "services over WebSocket" --> H
    H --> R
    R -.-> H
    H -. "live states" .-> P
    P -. "status, room, errors, battery" .-> A
```

## The problem

The usual way from Home Assistant to Apple Home with Matterbridge is the plugin `matterbridge-hass`. My robot showed up there, but its rooms and cleaning modes did not. Those are what you need every day: "vacuum the kitchen" is the normal case, "clean the whole flat" the exception.

So the goal was: tap the robot in Apple Home, choose rooms and mode, and see what it is doing, without the vendor's app.

## Features

| In Apple Home | Matter | In Home Assistant |
|---|---|---|
| Choose rooms | ServiceArea | script with the variable `rooms` (empty = whole flat) |
| Current room and progress | ServiceArea `currentArea`, `progress` | position from the Xiaomi cloud map (optional) |
| Vacuum, mop, both, quiet or max | RvcCleanMode | `select.*_set_clean_mode`, `select.*_set_fan_mode` |
| Start and stop | RvcRunMode | room script or `vacuum.start`, `button.*_stop_clean` or `vacuum.stop` |
| Pause, resume, send home | RvcOperationalState | `vacuum.pause`, `vacuum.start`, `vacuum.return_to_base` |
| Running, paused, charging, docked | RvcOperationalState | `sensor.*_status`, else the state of `vacuum.*` |
| Errors such as "stuck" | RvcOperationalState `operationalError` | `sensor.*_error` |
| Battery and charging | PowerSource | `sensor.*_battery_level` |
| Identify | Identify | `button.*_seek_robot` or `vacuum.locate` |

## Supported robots

| Robot | What works |
|---|---|
| JONR P20 Pro through Xiaomi Miot | everything above; the rules come from daily use of this robot |
| Other robots through Xiaomi Miot | start, pause, send home and basic status. Modes, detailed status and error names need a model profile. |
| Any other `vacuum` entity in Home Assistant | start, pause, send home and basic status, not tested |

Xiaomi Miot supports a wide range of Xiaomi Home devices, but every model uses its own words: what is `OnlySweep` or error `4008` here can be named differently on the next robot. That is why these values live in [`src/models`](src/models). To add a model, copy [`jonrP20Pro.ts`](src/models/jonrP20Pro.ts), adjust the values and register it in [`index.ts`](src/models/index.ts) and in the `model` list of the configuration schema.

<details>
<summary>Mapping of the JONR P20 Pro: status, modes, errors</summary>

| Robot status | Matter |
|---|---|
| sweeping, relocation, gowash | Running |
| stationworking (washing the mop) | Running during a task, else Docked |
| paused | Paused |
| go charging | SeekingCharger |
| charging | Charging |
| charged | Docked |
| idle, sleeping | Docked or Stopped, depending on `vacuum.*` |

| Mode (label) | clean_mode | fan_mode |
|---|---|---|
| 1 Vacuum (Saugen) | OnlySweep | Auto |
| 2 Vacuum, quiet (Saugen leise) \* | OnlySweep | Quiet |
| 3 Vacuum, max (Saugen max) \* | OnlySweep | Max |
| 4 Mop (Wischen) | OnlyMop | unchanged |
| 5 Vacuum and mop (Saugen & Wischen) | BothWork | Auto |
| 6 Vacuum max and mop (Saugen max & Wischen) \* | BothWork | Max |

\* only with `suctionModes`. Labels and error texts are German.

| Code | Meaning | Matter |
|---|---|---|
| 4001 | dust box missing | DustBinMissing |
| 4003, 4004 | roller or side brush entangled | BrushJammed |
| 4005 | drive wheel blocked | WheelsJammed |
| 4007, 4008, 4011 | laser sensor obstructed, blocked or cover jammed | NavigationSensorObscured |
| 4009, 4012, 4014, 4016 | wheel slipping, stuck, suspended, tilted | Stuck |
| 4017, 4018 | start in a restricted zone or on carpet | UnableToStartOrResume |
| 4021 | mop pad holder missing | MopCleaningPadMissing |
| 4501 | dust bag missing | DustBinMissing |
| 4502 | clean water tank empty or missing | WaterTankEmpty |
| 4503 | dirty water tank full or missing | DirtyWaterTankFull |
| 4006, 4013, 4020, 4506, 4507, 4901–4903 | sensor, mop and water problems, with their own text | UnableToCompleteOperation |
| other | unknown error | UnableToCompleteOperation |

</details>

## Requirements and dependencies

**To use it**

| What | Why |
|---|---|
| [Matterbridge](https://github.com/Luligu/matterbridge) 3.11 or newer | Runs the plugin and provides the Matter node. The plugin checks the version on start. |
| Node.js 22.13 or newer | Comes with the built-in WebSocket client the plugin uses. |
| [Home Assistant](https://www.home-assistant.io) with a long-lived access token | Source of all states and target of all commands. |
| [Xiaomi Miot](https://github.com/al-one/hass-xiaomi-miot) (installed through HACS) | Connects the robot to Home Assistant and creates the entities. |
| A Home Assistant script for rooms | Starting single rooms differs by model, so a script does it. Example: [`examples/home-assistant-script.yaml`](examples/home-assistant-script.yaml). Without it there is no room selection. |
| An Apple home hub (HomePod or Apple TV) | Apple Home needs one for Matter devices. |

The plugin has **no npm packages of its own at runtime**. Matterbridge provides the Matter libraries ([matter.js](https://github.com/matter-js/matter.js)) and links itself into the plugin.

## Installation

1. In the Matterbridge frontend, enter `matterbridge-miot-vacuum` under *Plugins* and choose **Install**.
2. Configure the plugin (see below) and restart Matterbridge.
3. The robot appears under *Devices* with its own QR code for Apple Home.

To build it yourself, run `npm install && npm run stage` (Node.js 22.18 or newer), copy `.deploy/matterbridge-miot-vacuum` to the Matterbridge machine and add its path under *Plugins*.

## Configuration

### Address and token

Both are set in exactly one place, and [`resolveConnection`](src/config.ts) is the only code that reads them:

| Setting | In the plugin configuration | Or as environment variable |
|---|---|---|
| Home Assistant address | `host`, e.g. `ws://homeassistant.local:8123` | `HA_URL` |
| Long-lived access token | `token` | `HA_TOKEN` |

The plugin configuration wins. Use the environment variables, for example with Docker, if the token should not be in a configuration file. You create the token in Home Assistant under *Profile → Security*. Never commit it.

### Everything else

```json
{
  "deviceName": "Saugroboter",
  "model": "jonr-p20-pro",
  "entityPrefix": "my_robot",
  "roomScript": "script.robot_clean_rooms",
  "rooms": [
    { "id": 1, "name": "Living room" },
    { "id": 2, "name": "Kitchen" }
  ]
}
```

| Field | Meaning |
|---|---|
| `model` | profile of the robot, see [Supported robots](#supported-robots) |
| `entityPrefix` | `my_robot` stands for `vacuum.my_robot_robot_cleaner`, `sensor.my_robot_status` and so on |
| `entities` | single entities with other names, e.g. `{ "vacuum": "vacuum.robby" }` |
| `roomScript` | script that cleans the rooms passed as `rooms` |
| `rooms` | the robot's room ids with their names |
| `suctionModes` | offer the quiet and max modes |
| `reportStationErrors` | also report errors of the station |
| `errorCodes` | add error codes, e.g. `{ "code": 12, "state": "BrushJammed", "text": "Brush blocked" }` |
| `mapObject` | `obj_name` of the Xiaomi cloud map, for the current room |

All fields are described in the Matterbridge frontend.

## Decisions

| Decision | Why |
|---|---|
| Own Matter node instead of a device behind the bridge | Apple Home requires it for robot vacuums. It is paired once, separately. |
| Show errors only while they really stop the robot | Apple Home does not allow a start in the error state, but the robot keeps old error codes after docking. A stale code must not block the controls. |
| An empty water tank is no error by default | Vacuuming still works. `reportStationErrors` changes that. |
| Washing the mop belongs to the task | The robot returns to the station in between. Without this rule, Apple Home would show the job as finished halfway. |
| After a command, the expected state stays until Home Assistant reports a change (90 s at most) | Home Assistant polls the robot only now and then, otherwise the tile would jump back. If the command fails, the real state returns at once. |
| Mapping without network or Matterbridge ([`mapping.ts`](src/mapping.ts)) | The rules are in one place and can be tested on their own. |

## Tests

Unit tests cover the mapping and the connection. In the end-to-end tests a real Matter controller pairs with the plugin and drives a simulated robot. GitHub Actions runs both on every push.

## Built with AI

I built this with Claude Code. Requirements, decisions and acceptance were mine, the implementation was joint work. Many rules above come from watching the real robot, such as the stale error code after docking, and are covered by tests. The end-to-end test paid off early: it found that "paused" could flip back to "running" when Home Assistant reported two entities shortly after each other, something the unit tests could not see.

## License

[MIT](LICENSE) · Mats Sauermann · https://github.com/MatLuscas

Not affiliated with Xiaomi, JONR, Apple or the Matterbridge project.
