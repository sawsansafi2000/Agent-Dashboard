'use strict';

const fs = require('node:fs');
const path = require('node:path');
const IN = 8, HIDDEN = 12, OUT = 5;
const rand = () => (Math.random() - 0.5) * 0.5;
const weights1 = Array.from({ length: HIDDEN }, () => Array.from({ length: IN }, rand));
const bias1 = Array.from({ length: HIDDEN }, rand);
const weights2 = Array.from({ length: OUT }, () => Array.from({ length: HIDDEN }, rand));
const bias2 = Array.from({ length: OUT }, rand);
function tanh(value) { return Math.tanh(value); }
function target(x) {
    const [energy, vowel, open, smile, lip, blink, warmth, focus] = x;
    return [0.15 + open * 0.7 + energy * 0.12, 0.18 + lip * 0.72, -0.08 + smile * 0.36 - focus * 0.08, 0.03 + warmth * 0.12 + energy * 0.05, blink];
}
function forward(x) {
    const hidden = weights1.map((row, h) => tanh(row.reduce((sum, weight, i) => sum + weight * x[i], bias1[h])));
    const output = weights2.map((row, o) => Math.max(-1, Math.min(1, row.reduce((sum, weight, i) => sum + weight * hidden[i], bias2[o]))));
    return { hidden, output };
}
for (let epoch = 0; epoch < 80_000; epoch += 1) {
    const x = Array.from({ length: IN }, Math.random);
    const y = target(x); const { hidden, output } = forward(x); const rate = 0.018 / (1 + epoch / 30_000);
    for (let o = 0; o < OUT; o += 1) {
        const error = y[o] - output[o];
        for (let h = 0; h < HIDDEN; h += 1) weights2[o][h] += rate * error * hidden[h];
        bias2[o] += rate * error;
        for (let h = 0; h < HIDDEN; h += 1) {
            const gradient = error * weights2[o][h] * (1 - hidden[h] * hidden[h]);
            for (let i = 0; i < IN; i += 1) weights1[h][i] += rate * gradient * x[i];
            bias1[h] += rate * gradient;
        }
    }
}
let error = 0;
for (let i = 0; i < 1000; i += 1) {
    const x = Array.from({ length: IN }, Math.random); const y = target(x); const prediction = forward(x).output;
    error += y.reduce((sum, value, index) => sum + Math.abs(value - prediction[index]), 0) / OUT;
}
const model = { name: 'NV-NeuralFace-1', version: '1.0.0', architecture: [IN, HIDDEN, OUT], weights1, bias1, weights2, bias2, training: { samples: 80_000, meanAbsoluteError: error / 1000, source: 'procedurally-generated-viseme-samples', personalData: false } };
fs.writeFileSync(path.join(__dirname, '../portal/assets/nv-neural-face-model.json'), `${JSON.stringify(model)}\n`);
console.log(JSON.stringify({ name: model.name, meanAbsoluteError: model.training.meanAbsoluteError }));
