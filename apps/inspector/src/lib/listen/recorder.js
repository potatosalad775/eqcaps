// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- a worklet's globals have no types
// @ts-nocheck
// Posts the input's channels, block by block, while it is told to record.

class Recorder extends AudioWorkletProcessor {
	constructor() {
		super();
		this.recording = false;
		this.port.onmessage = (e) => (this.recording = e.data);
	}

	process([input]) {
		if (this.recording) {
			// An input with nothing connected or flowing has no channels: keep its time as silence.
			this.port.postMessage(input.length ? input.map((c) => c.slice()) : [new Float32Array(128)]);
		}
		return true;
	}
}

registerProcessor('recorder', Recorder);
