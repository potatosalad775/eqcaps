# Null Audio's PEQ Studio, against ktmicro-usb-hid

Started 2026-12-08. Nobody here has a device. Null Audio's one app serves several products built
on the KT02H20: the DAC plug of the **Ethos Ultra** cable's modular connector, which is shipping,
a standalone dongle and others. They may share one USB id, so the profile is named for the chip.

The bridge drives it as the app saves an EQ, on the KT Micro handler with options it already had.
The profile is `draft`; nothing is confirmed on a device.

## The app

Null Audio PEQ Studio, `https://peq.null-audio.com`, as served 2026-10-27, read 2026-12-08 for
facts only (D25). Null Audio's Android app (NA-PEQ 0.1.10, `com.kt02h20.peq`) is offered on the
same page; its release notes say it accepts only KT02H20 series DACs. Its EQ was not compared.

## What the app does

- **Transport**: WebHID, report 0x4B, 10 bytes, `[register, 0, 0, 0, cmd, 0, d0…d3]`. `R` 0x52,
  `W` 0x57, `S` 0x53 save to flash. Answers are matched by register and cmd; no write waits for one.
- **Devices**: the chooser lets through twelve vendor ids, with no product ids. One device is
  named: `3302:20C1`, "Null Audio". The app shows the USB product name the device reports and has
  no model list.
- **Connecting**: a 1 to register 0x24, then the firmware version, date and time (0x04/0x05,
  0x08–0x0A, 0x0C/0x0D) and 0x10/0x11.
- **Reading**: 0x65 to register 0x02, the ten band registers 0x26–0x2F, a 1 to 0x24, then the
  Gain Switch.
- **EQ**: 5 bands. Peaking, low-pass, high-pass, low shelf, high shelf, as type bytes 8 to 12 (the
  usual codes with bit 3 set); a type read back is taken as it comes. Freq 20–20000 whole Hz, gain
  ±12 dB in 0.1, Q 0.2–60 to two decimals from the slider.
- **Preview**: 0x65 to 0x02, each band's two writes 15 ms apart, a 1 to 0x24. Nothing is saved.
- **Save**: the same 10 ms apart, when the EQ changed; the Gain Switch, when it changed; then the
  save. The device leaves USB and comes back, and the app connects again and checks the gain.
- **Gain Switch**: register 0x3B, three steps: 7 Low, 11 Mid, 15 High (−9, −3 and +3 dB by the
  app's account). Another step reads as "Other setting". Written at once, kept only by a save.
- **Never sends**: register 0x66, a 0 to 0x24, a flash clear.
- **Plainly wrong**: the graph draws every band as peaking, whatever its type.

## Differences from the app

1. **Register 0x02.** The bridge does not write the 0x65. What the register does is unknown;
   Walkplay's app keeps its own preset index there, and the bridge leaves that alone too. If a
   push does not take, this is the first thing to try, and it would need a handler option.
2. **Every push saves.** The handler ends a push with the save, so a push is the app's Save, not
   its Preview, and the device leaves USB each time.
3. **EQ off.** The app has no switch; the bridge can write a 0 to 0x24, which turns the EQ off on
   Kiwi Ears' KT firmware and is untried here.

## Next

1. **A device**: which products report `3302:20C1` and under what USB product names (a profile
   each once they can be told apart), whether a push takes without the write to
   0x02, whether a 0 to 0x24 turns the EQ off, and a recording of the app.
2. **The Android app**, should it drive the device differently.
3. **The vendor watcher**: the page names one device, so it is not watched yet.
