# Null Audio's PEQ Studio, against ktmicro-usb-hid

Started 2026-12-08. Null Audio's one app serves several products built on the KT02H20: the DAC
plug of the **Ethos Ultra** cable's modular connector, which is shipping, a standalone dongle and
others. The app names one USB id, `3302:20C1`; the owner's cable reports another, `3302:20DD`
"EUC-01". So there are two profiles on one base: one named for the chip, for the id the app
names, and one for the EUC-01.

The bridge drives both as the app saves an EQ, on the KT Micro handler with options it already
had. The owner's EUC-01 was driven without the app, by the bridge with its profile, and by the app
with the traffic recorded (2026-12-12): its profile is `maintainer-verified`. The profile for the
app's own id stays `draft`; nobody here has such a device.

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
   Walkplay's app keeps its own preset index there, and the bridge leaves that alone too. The
   EUC-01 held 0x65 there as found and worked without the write, so whether it matters is open.
2. **Every push saves.** The handler ends a push with the save, so a push is the app's Save, not
   its Preview, and the device leaves USB each time.
3. **EQ off.** The app has no switch; the bridge writes a 0 to 0x24, which turns the EQ off on
   the EUC-01 as on Kiwi Ears' KT firmware.
4. **Answers.** The app waits for none; the bridge waits for each write's and the save's, since
   the EUC-01 gives one every time, and takes a flag other than 3 as a refusal.

## The owner's EUC-01, 2026-12-12

Driven over USB HID from a Mac, without the app. Firmware 1.0.1, built Apr 7 2026.

- **Identity**: `3302:20DD`, manufacturer "Null Audio", product "EUC-01". One HID collection
  (consumer control) with 10-byte reports 0x4B and 0x54 in both directions. Nothing was sent on
  0x54 and nothing arrived on it.
- **As found**: five peaking bands at 40, 150, 500, 2500 and 6000 Hz, 0 dB, Q 1 (not the app's
  editor defaults); 0x24 = 1; 0x02 = 0x65; Gain Switch step 13, none of the app's three.
- **Reads** answer without the write to 0x02.
- **Writes** are each answered with flag 3 within a few milliseconds. The band registers hold
  whatever is written: type bytes 0 to 16, gain to −100 dB, Q 0 to 65.535, frequency 0 to 65535.
  A read-back therefore says nothing about what the DSP accepts.
- **Save**: answered with flag 3 after 17 ms; the device left USB about 150 ms later and was back
  about a second after the save, with the bands, 0x24, 0x02 and the gain step kept.
- **By ear** (the owner, music playing, band 1 only, nothing saved): a −12 dB low shelf at 200 Hz
  was heard at once, so an unsaved write plays; a 0 to 0x24 took it away and a 1 brought it back;
  the shelf sounded the same with type byte 3 as with 11; the same numbers as a peaking band
  sounded different, the sub-bass back. So the type is honoured, and bit 3 made no audible
  difference on the low shelf.
- **The bridge with the EUC-01 profile**: read the bands, the EQ switch and the gain step; saved a
  curve with a peaking band, a low shelf and a high shelf, and read it back after the device
  returned; switched the EQ off and on; saved the bands as found again. No gain step was written.

## The app on the EUC-01, 2026-12-12

Recorded with the WebHID recorder
(`packages/device-bridge/test/recordings/2026-12-12-null-audio-euc-01.json`); the recordings test
finds no disagreement between the app, the handler and the profile.

- The app accepts the device, though it names another id, and shows "EUC-01" and firmware 1.0.1.
  For the manufacturer it shows the vendor id.
- It read the five bands and the gain step as the bridge does. With step 13 it lit no Gain Switch
  mode and showed "Other setting"; with 11 it lit Mid.
- Apply, with band 1 a low shelf at 194 Hz, −5.9 dB: the ten band writes (the shelf as type byte
  11) and the 1 to 0x24, each answered with flag 3.
- Gain Switch Low: one write of 7 to 0x3B, then a read. After Flash and the device's return the
  app read 7 and Low stayed lit; the shelf read back too. Mid afterwards: a write of 11.
- Flash: the writes again, the gain step, the save, answered with flag 3. During the save the app
  sent its next write before the answer to the one before had come.
- The graph drew the shelf as a peak.
- A second copy of the app was open in a background tab and connected again after the save; the
  device's answers to it are in the recording too, and the test leaves them out.
- The app cannot set step 13, so it could not put the device back as found; that was done over
  USB HID without it (13 written to 0x3B, then the save), and the device took and kept it.

## Next

1. **By ear or by measurement**: low-pass, high-pass and high shelf; what the DSP does past the
   editor's limits; whether the Gain Switch acts before or after the EQ; what steps other than
   the app's three do (step 13 is 0 dB by the app's own figures, unmeasured).
2. **Register 0x02**: what it does. Trying it means writing something other than 0x65 there.
3. **The other products**: which report `3302:20C1`, and under what USB product names.
4. **The firmware version**, which the device gives and the bridge does not read.
5. **The Android app**, should it drive the device differently.
6. **The vendor watcher**: the page names one device, so it is not watched yet.
