class LocalScribeInputProcessor extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const ch0 = input[0];
      const copy = new Float32Array(ch0.length);
      copy.set(ch0);
      this.port.postMessage(copy, [copy.buffer]);
    }

    const output = outputs[0];
    if (output && output[0] && input && input[0]) {
      output[0].set(input[0]);
    }

    return true;
  }
}

registerProcessor('localscribe-input-processor', LocalScribeInputProcessor);
