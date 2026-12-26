# Loopback spike

Plays sweeps through a CrinEar Protocol Micro with different EQ writes, records its analog output,
and says what the firmware did with each write. A read-back can't: the device returns the fields it
was sent, whatever it filters by.

It is a maintainer's tool, apart from the inspector, which never writes to a device (D40). It
settles what the hardware does, not why a vendor's app sends what it sends, and its results are
not for correcting values (D39).

## Setup

```
PC ── Protocol Micro ── AUX cable ── microphone jack of a splitter ── Apple USB-C adapter ── PC
```

- Take your earphones out of the Protocol Micro. The tests boost by up to 14 dB.
- Use the 3.5 mm output. A balanced output must not go into this input.
- The splitter has to be the headset kind (one 4-pole plug to a microphone and a headphone jack),
  not one that doubles a headphone output.
- The adapter decides whether a microphone is there from the load it sees when something is plugged
  in, and may not take a DAC's low output impedance for one. If the level step hears nothing, plug
  the splitter in again with the AUX cable connected. If it still hears nothing, use an audio
  interface's line input.
- Set the Protocol Micro's volume to about half and note its sample rate. On a Mac, both are in
  Audio MIDI Setup, and the browser needs the microphone permission (System Settings, Privacy &
  Security). In Windows they are in the device's properties under Sound settings; turn off audio
  enhancements there too, for both devices.

## Run

```sh
npm run loopback
```

Open the address it prints in Chrome or Edge, with vendor EQ apps closed, and follow the three
buttons. Check that the page picked the right output and input. A run takes under a minute. Then
download the results, set the Protocol Micro to another sample rate (48 and 96 kHz are the two that
matter) and run again: coefficients are designed for 96 kHz, so a DSP that runs at the stream's rate
moves every band.

## What it tests

| Test | What it settles |
| --- | --- |
| Peak at 1 kHz, Q 8 | That a write is heard at all, and whether the band lands on its frequency |
| Fields and coefficients that disagree, both ways round | Which of the two the firmware filters by, and at what rate |
| Low shelf, Q 2, as Walkplay's web app writes it | Whether the Q the app shows is heard, or the fixed slope of the coefficients it sends |
| Low shelf, +3 dB, Q 4, as the bridge writes it | Whether a steep shelf comes out as designed, overshoot included |

Everything is measured against a flat EQ, which is measured again at the end. "Unclear" means that
no explanation is within 1 dB RMS, or that two are about as close.

## What it writes

Band writes, the pre-gain and the apply command, never the save. It reads your EQ first and writes
it back at the end, byte for byte, also after a failure. If the page is closed during a run, it
offers to put the EQ back next time. Replugging should bring the saved EQ back too, but nobody has
checked that on this device.
