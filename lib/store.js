'use strict';
// Tiny JSON-file store with atomic writes. Fine for a single-process prototype.
// Production should use a real database with a unique constraint on (night) for confirmed/held stays.

const fs = require('fs');
const path = require('path');

function blank() {
  return { bookings: {}, refs: {}, outbox: [], appsheet: [], settings: {}, mockTx: {} };
}

class Store {
  constructor(file) {
    this.file = file || null; // null = in-memory (tests)
    this.state = blank();
    if (this.file && fs.existsSync(this.file)) {
      try {
        this.state = { ...blank(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      } catch (e) {
        throw new Error(`Data file ${this.file} is not valid JSON: ${e.message}`);
      }
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, this.file);
  }

  // Clears bookings, inbox, previews and simulator data. Keeps edited test settings.
  reset() {
    const settings = this.state.settings;
    this.state = { ...blank(), settings };
    this.save();
  }
}

module.exports = { Store };
