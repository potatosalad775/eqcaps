# Walkplay's own app, against walkplay-hid

`walkplay-hid` was ported from devicePEQ, and NICEHCK's app ([nicehck.md](nicehck.md)) disagreed
with it in places. Walkplay's own apps are the reference for the chip. Both are read for facts only
(D25: facts may become data; nothing is copied) and cited as a `vendor-app` source:

- the web app, peq.szwalkplay.com ("TTGK", the platform of NICEHCK's devices too), read on
  2026-10-28, and a newer build of it on 2026-12-08;
- the Android app, version 2.3.1, package `com.ttgk.musicbox`, read on 2026-11-12, with its
  [product catalog](#the-product-catalog-2026-11-12).

The maintainer has a CrinEar Protocol Micro (scheme 11) and NICEHCK's devices, which speak the
same 0x4B protocol. No scheme 17 or 19 device is at hand.

State (2026-11-12): every Walkplay group, and 12 of the 19 device profiles of other brands, follow
Walkplay's apps; seven stay on devicePEQ's shape (Next 7). Schemes 17 and 19 are on
`ktmicro-usb-hid`, as the Android app drives them. Q and pre-gain take the web app's limits, wider
than the Android app's. Nothing of it is confirmed on a device beyond what the two
maintainer-verified profiles read. Since 2026-11-01 a push writes as the vendor apps do (D50): the
bands, the apply and save, then the pre-gain and `[1,0x04]`, as NICEHCK's app was recorded doing.
devicePEQ's commit also sent `[1,5,0]` and `[1,0x17,0]`, which belong to the app's factory reset,
and they reset a Tanchjim Space II's DAC settings (tanchjim.md). The WebHID recorder's
`walkplay-peq` adapter records the web app; the recording tests check its writes with NICEHCK's
write checks, not yet its snapshots (Next 4).

## What the app does

- **The app picks the chip family from the product's scheme number** (web app, 2026-12-08): S17
  and S22 → KT02H20, S19 and S23 → KT0231H, S21 → CB1300D, S24 → CB1100AU (another protocol,
  below), S26 → KT1213, S27 → CX31993, S28 and S2801 → MT2000, S30 → KT0230H, S32 → CB1200_32S;
  **every other scheme (S10, S11, S15, S16, S18, …) → CB**, the 0x4B protocol `walkplay-hid`
  speaks. The app's list of schemes has S25 and S29 without a family of their own, so it drives
  them as CB. For those two it shows none of its panel buttons, only the EQ editor it opens by
  default. The KT, CX and MT families are other chips (some 10-byte frames, some with a CRC),
  not covered here apart from KT0230H, the protocol MT2000 and KT1213 share and CX31993's
  frames (all below). CB1200_32S is not read yet.
- **CB1100AU (S24)** takes the whole EQ as one block: the ASCII header `EQ1#`, its length, the band
  count, a gain, then five 32-bit coefficients per band, closed by a CRC-16 (polynomial 0x1021,
  start 0xFFFF). The app sends it as nine 32-byte reports on report id 0xCB, each starting with
  0xCB and its index, 10 ms apart, then `[1,tag,0,0,FF]` to apply or `[1,tag,0,1,FF]` to save;
  `[0x80,0,0,0,FF]` reads the tag (byte 1). It offers no firmware, mic, DAC or pre-gain control
  for it; 10 bands of the five types.
  - **The numbers:** the gain is a linear factor scaled by 2^23, which the app always sends as
    0 dB; a coefficient is scaled by 2^27, in the order b0, b2, −a1, b1, −a2. Nine reports hold
    12 bands at most.
  - **The filters:** RBJ biquads with the angle π·f/48000, which is a design for 96 kHz, as the CB
    protocol's coefficients are. The shelves use alpha = sin/2Q, not the slope form of the CB
    protocol, and low-pass and high-pass are true pass filters whose gain is ignored.
  - **No read:** the device answers only the tag. A band is on the wire as coefficients alone, so
    nothing a device holds can be shown, and a shelf at 0 dB is the same write as a peak at 0 dB.
  - The bridge writes it as the app's save does (the block, then the save), since 2026-12-08.
    The scheme 24 group asks for that (2026-12-10); nothing is tried on a device.
- **KT0230H (S30)** is a KT Micro register chip, as schemes 17 and 19 are (web app, 2026-12-09):
  10-byte frames on report 0x4B.
  - **Bands:** 10, from register 0x3D, each a gain register (s16 dB × 10, then the frequency in
    whole Hz) and a Q register (u16 × 1000, then the type code + 8). The editor is the CB schemes'
    (below); the high shelf is off for scheme 30, so PK, LS, LP and HP.
  - **Writing the EQ:** 1 to register 0x3C, the app's preset tag to 0x70, then the bands, and
    nothing after them. Saving adds `[0,0,0,0,0x63]`. The app never sends this chip the `0x53`
    commit that ends a push on the other KT Micro devices. Its factory reset is `[0,0,0,0,0x44]`.
  - The bridge can write it as the app's save does (1 to 0x3C, the bands, then the `0x63` frame),
    since 2026-12-09, and leaves the tag alone, as on schemes 17 and 19. The scheme 30 group
    asks for that; nothing is tried on a device.
  - **Pre-gain:** the slider (−9 to 0 dB, whole dB) writes register 0x79 as minus ten times the
    dB, on its own, not with the bands.
  - **Reads:** the tag (register 0x70, byte 6) and the firmware (registers 6 and 7, ASCII in bytes
    6 to 9). The app reads no band back.
  - The app also has a mic EQ, mic gain and in-ear monitoring for it, not covered here.
- **MT2000 (S28 and S2801) and KT1213 (S26)** share a protocol of their own (web app,
  2026-12-12): the app drives the three schemes with the same frames and the same effects panel.
  - **Frames:** on report id 0x57, each starting `3F 5A A5`, then a sequence byte, the length of
    what follows it, a command (0x48 for the EQ, 0x42 for the mic EQ), 0x80 and an address. An
    EQ write is closed by a CRC-16/ARC (polynomial 0x8005, reflected, start 0) of the whole
    frame, low byte first. The sequence byte of a write is 0x01, 0x41, 0x81, 0xC1 in turn, from
    0x01 on every edit; a read's is 3.
  - **Bands:** ten bytes each from address band × 10: the frequency (× 10, 32-bit) at 0, Q
    (× 1000) at 4, the gain (s16 dB × 10) at 6, the type (PK 0, LP 1, HP 2, LS 3, HS 4) at 8 and
    an enable byte at 9. The app writes each field in a frame of its own, the enable always 1,
    and every band on every edit, with nothing between the frames.
  - **Saving:** `[5,1,1,0,FF]` on report 0x4B, with no CRC, 100 ms after the bands. The preset
    tag is `[6,1,3,0,tag,FF]` on the same report, and `[6,80,3,0,0,FF]` reads it (byte 4 of the
    answer).
  - **Reading:** on connecting the app asks for the whole EQ, `3F 5A A5 03 08 48 80 00 00` with
    no CRC. The answer starts with a report `5A A5`, a sequence byte, a length, `48 80 00 00`
    and the first bytes; the length less 4 is the size of the EQ, and the rest comes in further
    reports that hold nothing but bytes. The app takes 15 bands from it.
  - **Editor:** 15 bands by default, of the five types, 20 to 20000 Hz, Q 0.1 to 10, ±10 dB, and
    no pre-gain slider.
  - **Effects:** volume, surround and reverb, virtual and dynamic bass, a compressor, a limiter,
    noise reduction and mic gain. Their frames take the CRC from the command byte on, not from
    the start of the frame as the EQ's do.
  - `walkplay-mt2000-hid` speaks it since 2026-12-12: a pull reads the whole EQ, a push writes
    the bands and saves, as the app's save does. It leaves the tag and the effects alone. One
    base holds the editor for the three schemes, with a group each, since 2026-12-12. Nothing
    is tried on a device.
- **CX31993 (S27)** is a Conexant chip with frames of its own (web app, 2026-12-17), not the
  ones `conexant-usb-hid` speaks.
  - **Frames:** 61 bytes on report 1: a 0, the count of 32-bit words after the fixed word (u16),
    the command (u16: 0x40 for the EQ, 0x41 for the mic EQ), the fixed word 0x8E4A6800, the
    operation (2 sets coefficients, 3 saves), then the words, all little-endian.
  - **Bands:** a frame per band, numbered from 1, holding coefficients only: the sample-rate index
    (always 5, 48 kHz; 4, 6, 7 and 8 stand for 44.1, 96, 192 and 384 kHz), the band, then a shift
    word and b0, b1, b2, −a1, −a2. The app writes every band on every edit, with nothing between
    the frames and nothing after them.
  - **The numbers:** 24-bit coefficients scaled by 2^(23 − shift), the shift taken from the
    largest of them, and the shift word is the shift + 2. The app tries 32 roundings of the five
    and keeps the stable one whose response is closest to the design at three frequencies. It
    doesn't send a band that comes out unstable.
  - **The filters:** RBJ biquads with the angle 2π·f/48000, a true 48 kHz design. The CB protocol
    uses π·f/48000. Q and gain are rounded to 1/256 first. The peak takes the bandwidth form, Q
    turned into octaves. The shelves use 2·√A·alpha with alpha = sin/2Q. Low-pass and high-pass
    are true pass filters, scaled by the band's gain as a linear factor. A peak or shelf at 0 dB
    is written flat.
  - **Saving:** the same header with operation 3 and nothing after it (a count of 1), a second
    after the bands start.
  - **Editor:** 9 bands by default, of the five types (LS, PK, HS, LP, HP, none excluded), the CB
    schemes' limits, and no pre-gain slider. The app shows no panel button for scheme 27 and
    offers no read, tag, firmware, pre-gain or reset for the chip. The device's answers are only
    logged.
  - **Against `conexant-usb-hid`** (the Moondrop FreeDSP's protocol, from devicePEQ): it shares
    the 61-byte report 1 and the sample-rate indices 4 to 7. Here the header sits two bytes
    earlier, with another fixed word. There is no frame of frequency, Q and gain, only one
    coefficient frame at 48 kHz where that handler sends four, and another fixed-point form. The
    push ends with operation 3, not the mode frame `[90, 0]`.
  - **The bridge** writes what the app's save writes, the same choice of rounding included, with
    three differences. A low-pass or high-pass goes out at 0 dB whatever its gain, since a pass
    filter has none (SPEC §5.3). A band with no stable form is refused, not left out. The save
    waits a second after the last band, not the first. Nothing is tried on a device.
- **Writing the EQ** (CB; compared 2026-12-24 on schemes 11, 13, 15, 16, 18, 20, 21 and 25, the
  same bytes on all of them): every band frame, then `[1,0x0A,4,0,0,FF,FF]`, which applies it, with
  no pause between them. Choosing a preset adds `[1,0x01,0]`, which writes it to flash, a second
  later; an edit is not saved. A band frame carries the pre-gain in byte 34 and the preset's number
  in byte 35, 0 for a new custom EQ.
  - **The pre-gain slider** sends `[1,3,2,0,dB]` alone. A preset's own pre-gain goes only in byte
    34.
  - **The bridge** sends the pre-gain, the bands, the apply and, a second later, the save, since
    2026-12-24. It waits for each write to be sent, which the app doesn't: a Protocol Micro lost 2
    of 120 bands sent all at once, and none of 240 sent one by one.
  - **One handler for every scheme.** What differs is the brand's app: NICEHCK's and Tanchjim's
    order and pauses are options (nicehck.md, tanchjim.md).
  - **Scheme 32** says 0x25 in byte 2 of a band frame, where the others say 0x18, and has 32 bands.
    The rest is the same. The bridge has no option for it yet.
- **The coefficients** (CB): RBJ, Q2.30, `[b0,b1,b2,−a1,−a2]` at 96 kHz, compared with the
  handler's on 2026-12-24 (web app).
  - **Peaking, low-pass and high-pass** are true sections, and the handler's match bit for bit.
    Until then it sent peaks for the passes, which is devicePEQ's form.
  - **Low shelf: broken in the app.** Every one goes out with the slope 0.8. The Q the user sets is
    stored and moves the app's graph, but not the coefficients. The handler uses the Q
    (alpha = sin/2Q, the form that fits the graph). Until then it took Q for the slope, which is
    devicePEQ's form and gave zeros for a steep shelf.
  - **High shelf: broken in the app** (scheme 16). It takes 0.85 of the gain, and Q as the slope,
    held to 0.5–5. It scales by 2^27, where every other type has 2^30, and clips at ±(2^27 − 1).
    A cut is the boost of the same size with b0, b1 and b2 negated. That accounts for 27 of 27
    bands. Q2.30 can't hold most boosted high shelves (+3 dB at Q 0.7 passes ±2 at 6 kHz and
    below), so the handler's wrap there. The app doesn't offer the type on schemes 11, 13 and 20.
- **`[1,0x05,n]` and `[1,0x17,0]` appear only in the factory reset** (`[1,5,1]`…`[1,5,4]` after
  writing default bands). There is **no EQ on/off command** in the app.
- **Reads**: firmware `[0x80,0x0C]` (ASCII from byte 3); tag `[0x80,9,0]` (byte 35); pre-gain
  `[0x80,3,2,0,0]` (byte 4); mic gain `[0x80,2,0]` (byte 4, s8); DAC filter `[0x80,0x11]`, work
  mode `[0x80,0x1D]`, gain mode `[0x80,0x19]` (byte 3); balance `[0x80,0x16,2,ch,0]` (dB in byte 5,
  the high byte of the ×256 value); noise reduction `[0x80,0x1B,0]` (byte 3).
- **Control writes**: DAC filter `[1,0x11,1,v]` (1 FAST-LL … 5 NON-OS), work mode `[1,0x1D,1,v]`,
  gain mode `[1,0x19,1,v]` (0–2), balance `[1,0x16,4,ch,0,−dB,0]` (one channel cut, the other 0),
  mic gain `[1,0x02,2,0x80,dB]`, noise reduction `[1,0x1B,1,v]` followed by a save to flash.
- Filter types LS 1, PK 2, HS 3, LP 4, HP 5. Schemes 11, 13 and 20 have no high shelf in either
  app; scheme 21 has one in the Android app and none in the web app.
- **The editor's limits.** Android app, 2026-11-12: Q up to 5, pre-gain −8 to +4 dB in whole dB.
  The web app is wider: a scheme 11 device read back Q up to 10 and a pre-gain from −16 to +6 dB
  through it (below). The band count per scheme, as the app gives it for its products (sampled,
  three products per scheme): 10: 8, 11: 8, 13: 8, 15: 8, 16: 10, 17: 5, 18: 10, 19: 6, 20: 10,
  21: 8, 24: 10, 25: 10, 26: 15, 28: 15. Types: PK, LS, HS, LP, HP, less the high shelf above.
- **The web app's editor** (2026-12-08) is the same for every CB scheme: 20 to 20000 Hz, Q 0.1 to
  10, ±10 dB. The band count is the product's own when its details give one, else the app's
  number for the scheme (5 for 17 and 22, 6 for 19 and 23, 9 for 27, 10 for 16, 18, 20, 24 and 30,
  15 for 26, 28 and 2801, 32 for 32), else 8. Its pre-gain slider (−16 to +6 dB, whole dB) is
  enabled only for schemes 11 to 23, 30 and 32: not for 24, 25, 27 or 29 (S10 isn't in its list
  of schemes).
- **Schemes 17 and 19 are KT Micro register devices** in the Android app (2.3.1), not the CB
  protocol devicePEQ uses for them (the first bullet):
  - Scheme 17: 5 bands from register 0x26, the frequency stored as half the Hz, types PK, LS, HP,
    LP. Scheme 19: 6 bands from register 0x35, whole Hz, types PK, HS, LS, HP, LP.
  - Every type byte is written with bit 3 set (code + 8) and read back masked.
  - After each write the app waits up to 1 s for the answer and goes on whatever it is.
  - After the bands it writes 1 to register 0x24 (17) / 0x34 (19), the register Kiwi Ears' firmware
    uses as the EQ switch, which Kiwi's app writes before the bands.
  - Then its own preset index to register 0x02 (17) / 0x16 (19).
  - Then the "DAC offset" slider: scheme 17 register 0x3b as a 1.5 dB step (−6 to +3 dB offered),
    scheme 19 register 0x57 in dB (−12 to 0).
  - Save adds the commit. Editor limits: 20 to 20000 Hz, ±10 dB in 0.1 steps, Q 0.1 to 5.
  - Not driven here: the microphone EQ and ADC gain, the flash erase.
- CB1300D (S21) adds an ADC (mic) EQ on cmd 0xDA in the band layout, 3D sound, reverb and modes
  (input reports 0x22–0x26, 0xD3), and scales its mic gain as 32767/15 per dB.

## On a device

- **Read-backs** behind the two maintainer-verified profiles. Band count and types agree with the
  app on both.
  - CrinEar Protocol Micro (scheme 11), read through the web app on 2026-10-03
    (`data/evidence/crinear-protocol-micro/2026-10-03-3f3bd4.json`): Q up to 10 and a pre-gain
    from −16 to +6 dB in whole dB, where the base's limits come from. Only its gain range (±15) is
    its own.
  - EarAcoustic Audio OSHUN DECO, 2026-10-04: Q 9.8984375 on band 1, which fits the base. Its
    gain, frequency, Q and pre-gain limits were skipped in that read, so they are the base's, not
    checked on the device.
- **Which half of a band the firmware filters by differs by device:**
  - **Protocol Micro** (scheme 11, firmware 0.2; loopback, 2026-12-24,
    `data/evidence/crinear-protocol-micro/2026-12-24-loopback-*.json`): the coefficients alone. The
    fields are only stored. A read returns both as sent, so it shows whether an app made them agree
    (`coefficients` of a pull, kept in evidence files), but not which one is heard.
    - The filters run at 93.75 kHz whether the stream is 48 or 96 kHz (44.1 kHz is not tried), so a
      band designed for 96 kHz lands 2.34% low.
    - All-zero coefficients in one band mute the whole output.
    - A low shelf set in the web app held the same coefficients at Q 0.5 and Q 8.
    - Pushes by the bridge as it is since that day came out as designed, within 0.02 to 0.13 dB
      RMS: a low shelf of +10 dB at Q 0.5, 2 and 8 (which peaks about 20 dB up), low-pass,
      high-pass, and a +6 dB peak with a pre-gain of −5 dB (0.26 dB when repeated, from one stray
      tone). The pushes left out the save.
  - **Protocol Max** (scheme 16; devicePEQ's sweeps of 2026-07-25): the fields. devicePEQ's handler
    sent peaking coefficients for every type until 2026-07-27, and the device still played true low
    and high shelves, within 0.06 to 0.3 dB, at the frequency asked for. All were at Q 1, which
    came out as the slope 1; what another Q does there is not measured. So the app's broken shelves
    do no harm on this device.
  - No other device is measured.
- **Mic gain** (2026-10-31), on the Protocol Micro (CB, firmware 0.2;
  `test/recordings/2026-10-31-crinear-protocol-micro*.json`, then every whole and half dB from −15
  to +15 written and read back). The field is s16 ×256 dB, as NICEHCK's app writes it; the device
  rounds it to the nearest 1.5 dB from −15 to +15 and answers that. Walkplay's app sends its
  whole-dB slider value + 0.5 (`[1,2,2,0x80,dB]`) and nothing after it; NICEHCK's follows with
  `[1,0x04]`. The NICEHCK PureAural rounds the same way (1.5 dB from −12 to +12, though NICEHCK's
  app offers whole dB). It ignores a request sent within about 50 ms of `[1,0x04]`, and for up to
  about 250 ms after a work mode switch (0x1D); it varies. Not seen yet: whether an unsaved change
  survives a replug.
- **No EQ switch** (2026-10-31). Neither vendor app has one, and the handler's off (`[1,1,0,…]`,
  the apps' save) left the EQ audibly on on the PureAural and the Protocol Micro, so `canEnable` is
  false for every Walkplay device.

## Differences and open disagreements

- **Balance read length** is 2 in Walkplay's app and 4 in NICEHCK's. The handler sends 4, and
  matches the answer on the channel byte only.
- **Q and pre-gain limits: Android app against web app** (2026-11-12). The Android app's editor
  stops at Q 5 and a pre-gain of −8 to +4 dB; the web app held Q up to 10 and a pre-gain from −16
  to +6 dB in whole dB on the Protocol Micro (above). devicePEQ's captures of the Protocol Max
  (pre-gain +6 dB), the ddHiFi DSP Cable (−9 dB), the CS43131 HiFi Audio DSP (−10 dB) and the
  Quark2 (a band with Q 6) are outside the Android app's limits. A base must not be narrower than
  what the vendor's web app sets and a device holds, so `walkplay-app` takes the wider of the two.
  The web app's limits are the same for every CB scheme (2026-12-08); only whether its pre-gain
  slider is enabled differs by scheme.
- **The Kiwi Ears AD1** is under scheme 17 in the catalog, but Kiwi Ears' own app writes it whole
  Hz; its own profile wins (D43).
- **The preset index of schemes 17 and 19.** The bridge doesn't write the app's preset index: there
  is no meaningful index to write, so the app may show a stale selection.

## The product catalog (2026-11-12)

Walkplay's Android app (version 2.3.1, package `com.ttgk.musicbox`), read for facts only (D25),
has a product catalog. `data/catalogs/walkplay.json` keeps a trimmed snapshot of it, refreshed by
the maintainer (D51, D52), and the groups' `match.usb` is generated from it, with a hand-kept
`extra` list of what only devicePEQ `0617f38` has.

- **What a product has:** vendor id, product id, scheme number, brand, model, title and update
  time.
- **The numbers, 2026-11-12:** 442 products under 15 vendor ids, 413 of them `0x3302`. By scheme:
  10: 2, 11: 175, 13: 46, 15: 16, 16: 95, 17: 37, 18: 23, 19: 18, 20: 2, 21: 18, 24: 2, 25: 2,
  26: 1, 28: 4, and scheme 1: 1 (a test row, product id `0xEEEE`). One row has a malformed product
  id (`0x43H1`).
- **2026-11-26:** 450 products: 8 added and 3 renamed, none removed and none moved scheme. Scheme
  28 now has 5 rows, still with no group (another chip family). Two of the new products have names
  of their own, Joy2Hear AA080 (scheme 21) and Strauss & Wagner (scheme 11). Like the catalog's
  other named products, they are left to their scheme's group.
- **2026-12-08:** scheme 24 has three TANGZU products (AMBER LION, LZD PRO, NE ZHA2), left without
  a profile: the bridge had no handler for CB1100AU that day. Scheme 29 has its first product,
  `0x3302:0x7203`, named only TBD; its group follows the web app (CB, 8 bands, no pre-gain).
- **2026-12-09:** scheme 30 has its first product, `0x3302:0x0301` (DAT4031HM-TT), left without a
  group at first: the bridge could not end a push as the app's KT0230H save does (above). Its
  group follows the web app (10 bands, PK, LS, LP and HP, the −9 to 0 dB slider).
- **2026-12-10:** scheme 24 has seven products, two of them new: TANGZU SUN LU BAN
  (`0x3302:0x8907`) and a second TANGZU AMBER LION (`0x3302:0x8908`, beside `0x8904`). Its group
  follows the web app's CB1100AU (10 bands of the five types, the editor's limits, no pre-gain),
  on the handler bridge 0.6.2 has. Scheme 25 has a third product, `0x3302:0x6417` under the brand
  欧凡, named only TBD; its group follows the web app (CB, 10 bands of the five types, no
  pre-gain).
  - **The products' details, the same day:** 10 bands for every product of schemes 24, 25, 29 and
    30, so scheme 29's group has 10 and not the web app's default of 8. The four TANGZU names
    (AMBER LION under both its product ids, LZD PRO, NE ZHA2, SUN LU BAN) have draft profiles of
    their own on the CB1100AU base, matched by product id alone: the names the devices report
    over USB are not known.
- **2026-12-12:** Walk Play's MT2000 `0x3302:0x2a04` moved from scheme 28 to 2801, beside Bingle's
  levithan3 GT (`0x2a02`), leaving scheme 28 with 3 products and 2801 with 2. Both schemes are
  the app's MT2000 (above); each has its group, as scheme 26 has.
- **2026-12-17:** scheme 27 has its first two products, `0x3302:0x9301` and `0x3302:0x9302`, both
  Walk Play CX31993, with 9 bands in the details of each. Their group follows the
  web app (9 bands of the five types, the editor's limits, no pre-gain).
- **Against devicePEQ's saved copy** (`walkplayPreprocessor/walkplay.json`, 367 products, newest
  2026-08-07): 75 new products, none removed, and one that moved scheme (`0x3302:0x39e0`, 16 to
  18). devicePEQ's `updateDeviceConfig.py` only merges that saved file into one vendor list and
  per-scheme product lists, where the groups' old cross product came from.
- **Limits of the catalog.**
  - Many brand and model names are placeholders ("TBD", "Need Update").
  - It misses products that exist: NICEHCK's StringSnow, Tears and 10th Anniversary Edition are
    absent or unnamed.
  - It lists products eqcaps drives with other handlers (several Moondrop `0x35d8` devices, Kiwi
    Ears AD1), so a scheme number alone doesn't prove the `walkplay-hid` protocol.
  - Scheme 32 has no group profile here: it is another chip family (the first bullet of "What
    the app does"), not read yet.

## Next

1. **Record** a Walkplay-scheme device in this app: connect, change a band and save, change each
   control, snapshot. That shows the commit and the controls on the wire, and the scheme number.
   NICEHCK's recordings (nicehck.md) show the apply and save frames, but nothing scheme-specific:
   the chip family a scheme picks, noise reduction, the high-shelf exclusions.
2. **What a replug keeps**: whether the save covers the pre-gain, and what a device does with a
   preset's pre-gain, which the app sends only in byte 34. The Protocol Micro ignores that byte
   (loopback, 2026-12-24): only `[1,3,…]` changed its level or what it reads back, at once and
   without `[1,4]`.
3. **Controls**: add `noiseReduction` (toggle, 0x1B). An app that changes a control may need to
   save it (`[1,1,0]`).
4. A snapshot checker for `walkplay-peq`.
5. **Scheme 24** (CB1100AU, 7 catalog products on 2026-12-10): its group and the four TANGZU
   profiles follow the web app. Open until a device answers: whether it takes the reports at
   all, whether the angle π·f/48000 puts a band where the app shows it, whether the gain in the
   block acts as a pre-gain, and the name each TANGZU device reports over USB.
   **Schemes 26, 28 and 2801** (1, 3 and 2 products on 2026-12-12): their groups follow the web
   app, on one base (15 bands of the five types, the editor's limits, no pre-gain). The band
   count is the app's default; the products' own details weren't read. Open until a device
   answers: whether it takes the
   frames at all, which span the CRC must cover (the app's EQ and effect frames disagree),
   whether the answer to the read comes as the app expects, whether a band whose enable byte is
   0 is silent, and whether a push should set the preset tag, which it leaves alone now.
   **Scheme 32** (CB1200_32S, 2 products): not read yet.
   **Scheme 27** (CX31993, 2 products on 2026-12-17): its group follows the web
   app. Open until a device answers: whether it takes the frames at all, whether
   a band sounds where the app shows it at sample rates other than 48 kHz, the only one the app
   writes coefficients for, and whether the save is needed for the EQ to be heard.
   **Schemes 25 and 29**: their groups follow the web app, with the 10 bands of their products'
   details; nothing is tried on a device.
   **Scheme 30** (KT0230H): its group follows the web app. Open until a device answers: whether
   the bands and register 0x79 answer a read (the app reads neither back), what `0x53` does on
   this chip, and whether 0x3C is an EQ switch.
6. **Device profiles for named catalog products** (D37), starting with the schemes the bridge
   already drives. Check each against its vendor's app first: the catalog also lists devices
   eqcaps drives with other handlers.
7. **Seven device profiles of other brands** stay on devicePEQ's shape, each with the reason in its
   notes. They move when a product id or a name places them.
   - ddHiFi HiFi DSP Audio with PD, Moondrop HiFi with PD, Moondrop MD-QT-042 and Truthear KEYX: no
     catalog row carries their name.
   - Walkplay CS43198 HiFi DSP Audio: the name is the title of catalog rows in scheme 11 and in
     scheme 16.
   - Walkplay ES9039 HiFi DSP Audio: no row has the name; the nearest rows are in schemes 15 and
     18.
   - NICEHCK Octave: its product id 0x39c3 is not in the catalog, and NICEHCK's own app is its
     reference (nicehck.md).
8. **Confirm on a scheme 17 or 19 device**: the frequency halving, the type bit, and whether a push
   without the preset index leaves the app usable.
