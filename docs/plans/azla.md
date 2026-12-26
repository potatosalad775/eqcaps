# AZLA's web EQ, against walkplay-hid, ktmicro-usb-hid and a KT0210 handler

Started 2026-12-26. AZLA's one web app serves four kinds of device: a Walkplay-protocol DAC, two
five-band KT02H20 products, a six-band KT0231H product, and a KT0210 product. The bridge drives
the first three kinds on handlers it had, with options, and the KT0210 on a handler of its own.
Every profile is `draft`: nobody here has an AZLA device. The AIM's base and profile wait for the
bridge release that carries its handler.

## The app

AZLA Equalizer 2.0, `https://eq.azla.co.kr`, as served 2026-12-26, read the same day for facts
only (D25). It runs in Chrome and Edge on Windows. Its firmware update was not read.

## What the app does

- **Products.** The page lists AIM-C, AIM8, AWACS and DMO-0 (earphones), the A500 (DAC) and PATINA
  (headset). The app itself goes by USB product name, and accepts five: "AZLA USB DAC-A500",
  "AZLA-SMART DAC", "THREE STARS Earphones", "AZLA-AIM" and "JYP". Which listed product reports
  which name is not said, beyond the A500.
- **Choosing a device.** The chooser lets through eleven vendor ids. A name it doesn't know is
  refused. It names three USB ids: `3302:4330` for the A500, `3302:2062` for THREE STARS and
  `31B2:0010` for the AIM; `3302:2010` and `31B2:0111` are kept in the chooser without a name.
  Walkplay's catalog gives `3302:2010` to "AZLA-SMART DAC". The interface is picked by the size of
  report 0x4B: 36 bytes or more for the A500, 10 for the others.
- **The A500** (Walkplay's own protocol): 10 bands, peaking, shelves, low-pass and high-pass,
  20–20000 whole Hz, ±12 dB, Q 0.5–5, no pre-gain. A preview is the ten band frames and the apply;
  a save adds a pre-gain of 0 dB and, 1.1 s later, the save. Bands carry a tag: one per sound mode
  (13, 11, 16, 12, 20), 14 otherwise. Only the tag is read from the device; the bands are
  remembered by the browser. Off is ten peaking bands at 0 dB.
- **SMART DAC and THREE STARS** (KT02H20): 5 bands from register 0x26, half the Hz in the
  frequency register, so 2 Hz steps; ±12 dB in 0.1, Q 0.1–16, the same five types. Bit 3 of the
  type byte switches the band; EQ off clears it on every band. A 1 goes to register 0x24 after the
  bands.
- **JYP** (KT0231H): 6 bands from register 0x35 in whole Hz, the same limits; register 0x34 is the
  EQ switch.
- **AIM** (KT0210): 15 filters from register 0x35 with commands of its own, the frequency in
  tenths of a Hz, each filter with its own switch. The editor shows five; the other ten are parked
  at 20 kHz, off. Four registers are checked before anything is read.
- **Every register write** on the three KT kinds: read everything, write what differs, read it
  back, and write the old values back if that fails. A save follows with no answer expected; the
  device may leave USB, and the app connects again and compares.
- **Bands must ascend** in frequency on the KT kinds; the editor refuses otherwise.
- **Never sends**: a pre-gain other than 0, a 0 to register 0x24, a factory reset.

## Differences from the app

1. **KT02H20 and KT0231H pushes** write every band register and the switch, with bit 3 of the type
   byte set and the bits above it cleared, and wait for each answer without looking at it. The
   app writes only what differs, keeps those upper bits, and checks each answer and a read-back.
2. **Every push saves** on those two, so a push is the app's save, not its preview.
3. **EQ off on the KT02H20** is a 0 to register 0x24, as on Null Audio's, not the bands' own
   switches. A device the app switched off reads as on.
4. **The A500's pre-gain** is left alone; the app sets it to 0 dB with each save. The bridge also
   reads the bands back after a push, which the app never does.
5. **No roll-back** on the KT0210: a write that fails stops with an error and nothing saved.
6. **Band order** is not enforced anywhere.
7. **Identity.** The bridge matches by USB id and name; only the KT0210 handler makes the app's
   register checks.

## Open

- Null Audio's app writes the KT02H20 in whole Hz, AZLA's in half Hz. Which an AZLA device
  takes needs a device.
- Units the app treats specially are not driven: an AIM that answers only through the vendor's
  codec, and a KT02H20 unit that answers reads without repeating the register.
- THREE STARS can hold out-of-range frequencies in bands that are off; the profile warns.

## Next

1. **The AIM's base and profile**, once a released bridge has the KT0210 handler.
1. **A device**: any of the five, recorded with the app.
2. **The USB ids and names**: JYP's id, the exact THREE STARS string, and which listed product
   reports which name.
3. **Whether the A500 answers a band read**, which decides if a pull works at all.
4. **Whether the firmware needs ascending bands**, and if so where to say it.
5. **The upper bits of the type byte** on the KT02H20 and KT0231H: kept, or safe to clear.
