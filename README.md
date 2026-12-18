# mqttsn-schema

Compact MQTT-SN payloads from one schema. You describe a device's messages once: their fields, how many bits each
takes, what a raw number means. From that the library packs messages bit by bit, without keys or tags, in C on the
device and in JavaScript on the gateway, in the browser and in tests. Both sides check everything they read.

Part of [hardcraft.ai](https://hardcraft.ai).

## Why

On a packet radio every byte costs air time, energy and the chance of a lost packet. A room sensor's climate report
(temperature, humidity, battery) is 32 bytes as JSON, about 18 as CBOR, about 9 as Protocol Buffers and **4 bytes**
packed from a schema. In a standard MQTT-SN PUBLISH that is 11 bytes on the air.

The packets carry no version and no field names. A device says once, in its ident message, which domain it belongs
to (a product or a project) and the number of its schema in that domain's registry. The gateway
reads every packet from that device with that schema. When the device gets new firmware it starts again and reports
the new number. Nothing in the packet is spent on what the gateway already knows.

## A schema

```json
{
  "name": "room",
  "messages": {
    "climate": {
      "id": 1,
      "dir": "up",
      "fields": [
        { "name": "temp", "type": "int", "bits": 16, "scale": 0.01, "unit": "°C" },
        { "name": "hum", "type": "uint", "bits": 8, "scale": 0.5, "unit": "%" },
        { "name": "bat", "type": "uint", "bits": 8, "scale": 0.01, "offset": 2.0, "unit": "V" }
      ]
    },
    "setup": {
      "id": 3,
      "dir": "down",
      "fields": [
        { "name": "period", "type": "uint", "bits": 12, "unit": "s" },
        { "name": "led", "type": "enum", "values": ["off", "on", "blink"] },
        { "name": "label", "type": "string", "max": 24 }
      ]
    }
  }
}
```

The whole example is [examples/room.json](examples/room.json).

| key | what |
| --- | --- |
| `name` | the schema's name, lower case letters, digits and `_`; the prefix of the C names |
| `messages.NAME.id` | the message's predefined MQTT-SN topic id, 1..65534 |
| `messages.NAME.dir` | `up` (device to gateway, the default), `down` or `both` |
| `messages.NAME.fields` | the fields, packed in this order |
| `doc` | a description, anywhere; not part of the hash |

Field types:

| type | keys | on the wire |
| --- | --- | --- |
| `uint` | `bits` 1..32, optional `scale`, `offset`, `unit` | `bits` bits; value = raw × scale + offset |
| `int` | `bits` 2..32, optional `scale`, `offset`, `unit` | two's complement in `bits` bits |
| `bool` | | 1 bit |
| `enum` | `values`: 1..256 names, optional `bits` | the index, in as few bits as hold it |
| `f32` | | 32 bits, IEEE 754 |
| `string` | `max` 1..255 bytes | the length in as few bits as hold `max`, then UTF-8 bytes |
| `bytes` | `max` 1..255 | the length, then the bytes |

`uint`, `int`, `bool`, `enum` and `f32` take `count` 1..255 for a list of fixed length.

## Wire format

Bits go least significant first: the first field starts at bit 0 of byte 0, and the lowest bit of each field comes
first. Fields follow each other without gaps, across byte boundaries. The last byte is padded with zero bits.

A reader refuses a packet that ends inside a field, has bytes left over, has a length above a field's `max`, an enum
index with no name, padding bits that are not zero, or a string that is not UTF-8.

### Framing

The payload goes in a standard MQTT-SN 1.2 PUBLISH on the message's predefined topic id, so a device publishes
without REGISTER, and with QoS -1 without connecting:

```
Length  MsgType  Flags  TopicId  MsgId  Data
1 or 3  0x0C     1      2        2      the packed payload
```

Any MQTT-SN gateway carries these packets; the schema is needed only where the payload is read.

### The schema hash

The hash is FNV-1a (32 bits) over a canonical form of everything that decides how a packet is read: the names, ids,
directions, field types, bits, scales, offsets, units, enum values, lengths and counts. Descriptions do not count. The
generated C has it as `<PREFIX>_SCHEMA_HASH`. A registry finds a schema by it; the device reports the schema's
number instead.

## The core messages

A few messages are on every device, whatever its domain and build: `ident`, `ping`, `reset` and the firmware update
messages. They are their own domain, number 0, with their own schema built into this package, so a gateway reads them
before it knows anything about the device. Like any schema's messages they are numbered 1, 2, 3 …; on the air message
*n* is topic id `0xFF00 + n`, and a schema's own ids stay below `0xFF00`.

| # | message | dir | fields |
| --- | --- | --- | --- |
| 1 | ident | up | domain uint16, schema uint16, build uint32, uid bytes ≤ 16 |
| 2 | ping | both | seq uint16; the other side answers with the same seq |
| 3 | reset | down | to: app or boot |
| 4 | ota_begin | down | size uint32, crc uint32 (CRC-32 of the image) |
| 5 | ota | down | offset uint32, data bytes ≤ 200; the sender picks the piece size for the link |
| 6 | ota_ack | up | offset uint32 (the next byte wanted), status: ok, bad_offset, bad_crc, busy, done |

A device sends `ident` first. Its domain and schema fields have fixed widths, 16 bits each, whatever a domain's
registry uses, because the gateway reads them before it knows the domain; ident goes once a connection, so the bytes
do not matter. The core's hash is fixed in the tests: messages may be added, never changed.

```sh
npx mqttsn-schema check core
npx mqttsn-schema c core --out firmware/      # mqttsn_core.h and .c, beside the build's own schema
```

## The registry

Each domain keeps a registry of its schemas by number. A build looks its schema up by hash: a schema already there
keeps its number, a new one gets the next. Schemas settle long before builds do, so the numbers stay few, and a
number counts only one domain's schemas, so a few bits do.

- The numbers are in two ranges, release builds and development builds (by default the lower and the upper half;
  0 means no schema). Both work the same way.
- At the end of its range a number goes round. The registry also keeps which device last reported which number, and
  a number is given again only when no device runs it.
- The registry is a folder of JSON files, meant for git: `registry.json`, `schemas/N.json` with the schema as written
  and its hash, and `devices.json`.

```sh
npx mqttsn-schema registry schemas/ --domain room --number 7 --bits 8   # release 1..127, development 128..255
npx mqttsn-schema c examples/room.json --registry schemas/ --rel --out firmware/
#   schema 1 (new) in room; room.h has ROOM_DOMAIN 7u and ROOM_SCHEMA_ID 1u, for ident
npx mqttsn-schema seen schemas/ board-0042 1                  # the gateway saw a device report it
npx mqttsn-schema decode schemas/@1 climate 59085ba1          # read with schema 1 of the registry
npx mqttsn-schema list schemas/
```

Each domain has a number, 1 to 65535, which its devices report in ident. In JavaScript the same is `newRegistry`,
`register`, `seen`, `forget` and `lookup` on plain data, so it also runs in a browser. A gateway reads a device's
ident with `readPublish(null, bytes)` and gives it to `identified(reg, ident)`, which checks the domain, keeps that
the device (by its uid) runs the number, and returns the schema to read its other packets with; `mqttsn-schema/registry-fs` loads and saves the folder.

## Command line

Node 20 or newer, no dependencies.

```sh
npx mqttsn-schema check examples/room.json
#   room  hash 1577d872
#       1  climate          up    32 bits, up to 4 bytes
#       ...
npx mqttsn-schema encode examples/room.json climate '{"temp":21.37,"hum":45.5,"bat":3.61}'
#   59085ba1
npx mqttsn-schema encode examples/room.json climate '{"temp":21.37,"hum":45.5,"bat":3.61}' --frame --qos -1
#   0b0c610001000059085ba1
npx mqttsn-schema decode examples/room.json --frame 0b0c610001000059085ba1
npx mqttsn-schema c examples/room.json --out firmware/
```

## JavaScript

```js
import { normalize, encode, decode, publish, readPublish } from 'mqttsn-schema';

const room = normalize(JSON.parse(text));         // checks the schema, works out sizes and the hash
const b = encode(room, 'climate', { temp: 21.37, hum: 45.5, bat: 3.61 });    // Uint8Array(4)
decode(room, 'climate', b).values;                // { temp: 21.37, hum: 45.5, bat: 3.61 }
const frame = publish(room, 'climate', values, { qos: -1 });
readPublish(room, frame);                         // { message: 'climate', id: 1, values, qos, msgId, ... }
```

Numbers with a scale or offset are given and returned as what they measure; `{ raw: true }` works with the numbers
on the wire instead. Values that do not fit are refused with an `EncodeError`, or clamped with `{ clamp: true }`.
Packets that do not read are refused with a `DecodeError`, whose `code` says why: `short`, `long`, `padding`,
`length`, `value`, `topic`, `type`.

## C

`mqttsn-schema c SCHEMA.json` writes `PREFIX.h` and `PREFIX.c`: plain C99, `<string.h>` only, no allocation.

```c
#include "room.h"

room_climate_t c = { .temp = 2137, .hum = 91, .bat = 161 };   /* raw numbers, see the comments in room.h */
uint8_t buf[ROOM_MAX_FRAME];
int n = room_climate_publish(&c, -1, 0, buf, sizeof buf);    /* 11 bytes, or a ROOM_ERR_ code */
radio_send(buf, n);

void room_on_setup(const room_setup_t *m) { set_period(m->period); }   /* only the handlers you need */
room_dispatch(rx, rx_len);                                             /* a received PUBLISH */
```

For each message there are `_encode`, `_decode` and `_publish`; for the messages that come down, a handler
`PREFIX_on_NAME` (weak, so define only those you use) and `PREFIX_dispatch`. The example schema compiles to about
1.2 kB of Cortex-M0 code.

## Tests

```sh
npm test
```

The JavaScript tests pack and read the example and hundreds of random schemas, feed random bytes to the reader and
check the framing against hand-worked bytes. The C test generates C for 26 schemas; JavaScript packs
random values, the C reads them, checks every field and packs them again to the same bytes, and random bytes go
through the C reader, all built with warnings as errors and the address and undefined-behaviour sanitizers. With arm-none-eabi-gcc on
the path the generated C is also built for a Cortex-M0.

## Licence

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The C this tool generates from your schema is yours.
