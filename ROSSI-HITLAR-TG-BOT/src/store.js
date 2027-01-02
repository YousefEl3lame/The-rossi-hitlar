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
    try {
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return { users: data.users || {}, payments: data.payments || {}, withdrawals: Array.isArray(data.withdrawals) ? data.withdrawals : [] };
    } catch (error) { throw new Error('تعذر قراءة قاعدة البيانات: ' + error.message); }
  }
  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.db, null, 2));
  }
  getUser(userId) {
    const key = String(userId);
    const today = todayKey();
    if (!this.db.users[key]) {
      this.db.users[key] = { plan: 'free', expiresAt: null, numbers: [], dailyUsage: { date: today, count: 0 }, pendingFlow: null };
      this.save();
    }
    const user = this.db.users[key];
    if (!Array.isArray(user.numbers)) user.numbers = [];
    if (user.plan === 'pro' && user.expiresAt && Date.now() > user.expiresAt) {
      user.plan = 'free'; user.expiresAt = null; this.save();
    }
    if (!user.dailyUsage || user.dailyUsage.date !== today) {
      user.dailyUsage = { date: today, count: 0 }; this.save();
    }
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
    user.dailyUsage.count += 1; this.save();
    return { allowed: true, remaining: plan.dailyCommands - user.dailyUsage.count };
  }
  activatePro(userId, paymentRef) {
    const user = this.getUser(userId);
    const pro = config.plans.pro;
    user.plan = 'pro'; user.expiresAt = Date.now() + pro.durationDays * 86400000; user.pendingFlow = null;
    if (this.db.payments[paymentRef]) { this.db.payments[paymentRef].status = 'paid'; this.db.payments[paymentRef].paidAt = Date.now(); }
    this.save();
  }
  recordWithdrawal(adminId, amountEgp, note = '') {
    const entry = { id: 'WD-' + Date.now(), adminId, wallet: config.withdrawWallet, amountEgp, note, createdAt: new Date().toISOString() };
    this.db.withdrawals.push(entry); this.save(); return entry;
  }
}
module.exports = new Store(config.dataFile);
