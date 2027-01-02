const fs = require('fs');
const path = require('path');
const config = require('./config');

function todayKey() { return new Date().toISOString().slice(0, 10); }

class Store {
  constructor(filePath) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.db = this.load();
  }
  load() {
    if (!fs.existsSync(this.filePath)) return { users: {}, payments: {}, withdrawals: [] };
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    return { users: parsed.users || {}, payments: parsed.payments || {}, withdrawals: Array.isArray(parsed.withdrawals) ? parsed.withdrawals : [] };
  }
  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = this.filePath + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(this.db));
    fs.renameSync(tempPath, this.filePath);
  }
  getUser(userId) {
    const key = String(userId);
    const today = todayKey();
    let changed = false;
    if (!this.db.users[key]) {
      this.db.users[key] = { plan: 'free', expiresAt: null, numbers: [], dailyUsage: { date: today, count: 0 }, pendingFlow: null };
      changed = true;
    }
    const user = this.db.users[key];
    if (!Array.isArray(user.numbers)) { user.numbers = []; changed = true; }
    if (user.plan === 'pro' && user.expiresAt && Date.now() > user.expiresAt) {
      user.plan = 'free';
      user.expiresAt = null;
      changed = true;
    }
    if (!user.dailyUsage || user.dailyUsage.date !== today) {
      user.dailyUsage = { date: today, count: 0 };
      changed = true;
    }
    // Avoid synchronous disk writes on every menu render/status lookup.
    if (changed) this.save();
    return user;
  }
  getPlanConfig(userId) {
    const user = this.getUser(userId);
    return config.plans[user.plan] || config.plans.free;
  }
  consumeCommand(userId) {
    const user = this.getUser(userId);
    const plan = this.getPlanConfig(userId);
    if (plan.dailyCommands === Infinity) return { allowed: true, remaining: 'غير محدود' };
    if (user.dailyUsage.count >= plan.dailyCommands) return { allowed: false, remaining: 0 };
    user.dailyUsage.count += 1;
    this.save();
    return { allowed: true, remaining: plan.dailyCommands - user.dailyUsage.count };
  }
  activatePro(userId, paymentRef) {
    const user = this.getUser(userId);
    const plan = config.plans.pro;
    user.plan = 'pro';
    user.expiresAt = Date.now() + plan.durationDays * 86400000;
    user.pendingFlow = null;
    const payment = this.db.payments[paymentRef];
    if (payment) {
      payment.status = 'paid';
      payment.paidAt = Date.now();
    }
    this.save();
  }
}
module.exports = new Store(config.dataFile);
