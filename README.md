<div align="center">

  <img src="./rossi-hitlar.png" alt="𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹" width="650" />

  # 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹

  **Advanced WhatsApp Multi-Device Bot · Smart Group Management · Owner Controls**
  <br />
  **بوت واتساب متطور · إدارة الجروبات · أوامر الأونر · لوحة تحكم وإدارة**

  <br />

  <a href="#english">
    <img src="https://img.shields.io/badge/Language-English-1d4ed8?style=for-the-badge" alt="English" />
  </a>
  <a href="#arabic">
    <img src="https://img.shields.io/badge/اللغة-العربية-059669?style=for-the-badge" alt="العربية" />
  </a>

  <br />

  <a href="https://whatsapp.com/channel/0029Vb8We2VKrWR2Z9E5KQ1P">
    <img src="https://img.shields.io/badge/WhatsApp_Channel-قناة_الواتساب-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="WhatsApp Channel" />
  </a>
  <a href="https://github.com/YousefEl3lame/The-rossi-hitlar">
    <img src="https://img.shields.io/badge/GitHub-Repository-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub Repository" />
  </a>
  <a href="https://rossi-hitlar-new-production.up.railway.app">
    <img src="https://img.shields.io/badge/Railway-Deployment-7B2CF5?style=for-the-badge&logo=railway&logoColor=white" alt="Railway Deployment" />
  </a>

  <br /><br />

  <img src="https://img.shields.io/badge/BOT-ROSSI%20%26%20HITLAR-dc143c?style=for-the-badge" alt="Bot name" />
  <img src="https://img.shields.io/badge/Platform-WhatsApp-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="WhatsApp" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" />

</div>

---

<a id="english"></a>

## 🌍 English Documentation

### ✨ Main Features

| Feature | Description |
| :--- | :--- |
| 🤖 **WhatsApp Multi-Device** | WhatsApp connectivity using the project's bot integration. |
| 👑 **Owner Controls** | Owner-restricted administrative commands. |
| 🛡️ **Group Management** | Group-level bot controls, including locking and unlocking bot commands. |
| 🚫 **Account Moderation** | Administrative account ban and unban controls. |
| 🧠 **AI Integration** | AI-related capabilities powered by the configured Google AI service. |
| 🖥️ **Web Dashboard** | Web interface and server-side management tools. |
| ⚡ **Modular Commands** | Organized command engine designed for extension. |
| 🌍 **Arabic-first Experience** | Arabic command names and responses, with English support where implemented. |

### 👑 Owner Commands

The following administrative commands are implemented in the ROSSI command engine:

| Command | Description |
| :--- | :--- |
| `.متصلين` | View connected/online information. |
| `.تست` | Run the bot test command. |
| `.هيب` | Owner utility command. |
| `.حظر_جروب` | Disable bot commands in the current group. |
| `.فك_حظر_جروب` | Re-enable bot commands in the current group. |
| `.حظر_حساب` | Ban a registered account. |
| `.فك_حظر_حساب` | Remove an account ban. |
| `.سيرفر` / `.داشبورد` / `.لوحة` | Open server/dashboard information. |

> Owner commands are intended for authorized bot owners only. Availability also depends on the bot being connected and the required database/services being configured.

### 🚀 Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/YousefEl3lame/The-rossi-hitlar.git

# 2. Enter the project directory
cd The-rossi-hitlar

# 3. Install dependencies
npm install

# 4. Configure environment variables
# Use .env.example as a reference.
# Add your private values through .env or your hosting provider's variables.

# 5. Start the web/server process
npm start

# To run the WhatsApp bot entry point separately, use:
npm run bot
```

### ☁️ Deployment

The project has a Railway deployment:

- **Production URL:** https://rossi-hitlar-new-production.up.railway.app
- Configure private environment variables in Railway.
- Keep authentication/session data and database storage persistent.
- Do not publish API keys, passwords, or WhatsApp session credentials in the repository.

### 📂 Project Structure

```text
The-rossi-hitlar/
├── assets/
│   └── moderation/
│       └── badwords.json
├── image/
├── plugins/
├── src/
├── server.ts
├── index.js
├── package.json
├── tsconfig.json
├── vite.config.ts
├── metadata.json
├── .env.example
├── rossi-hitlar.png
└── README.md
```

---

<a id="arabic"></a>

<div dir="rtl">

## 🇪🇬 التوثيق باللغة العربية

### ✨ مميزات 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹

| الميزة | الوصف |
| :--- | :--- |
| 🤖 **نظام واتساب** | تشغيل البوت والاتصال بواتساب باستخدام نظام المشروع. |
| 👑 **نظام الأونر** | أوامر إدارية مخصصة لمالك البوت. |
| 🛡️ **إدارة الجروبات** | تعطيل أو إعادة تفعيل أوامر البوت داخل الجروب. |
| 🚫 **إدارة الحسابات** | حظر الحسابات المسجلة وفك الحظر عنها من خلال صلاحيات الإدارة. |
| 🧠 **الذكاء الاصطناعي** | إمكانيات ذكاء اصطناعي حسب إعدادات خدمة Google AI. |
| 🖥️ **لوحة التحكم** | واجهة ويب وأدوات لإدارة ومتابعة النظام. |
| ⚡ **نظام أوامر مرن** | تنظيم الأوامر داخل محرك قابل للتطوير. |
| 🌍 **دعم العربية** | أوامر وردود عربية، مع دعم الإنجليزية في الأجزاء المطبّق بها. |

### 👑 أوامر الأونر

| الأمر | الوظيفة |
| :--- | :--- |
| `.متصلين` | عرض معلومات الاتصال والمتصلين. |
| `.تست` | تنفيذ أمر اختبار البوت. |
| `.هيب` | أداة خاصة بالأونر. |
| `.حظر_جروب` | إيقاف أوامر البوت داخل الجروب الحالي. |
| `.فك_حظر_جروب` | إعادة تشغيل أوامر البوت داخل الجروب. |
| `.حظر_حساب` | حظر حساب مسجل. |
| `.فك_حظر_حساب` | إلغاء حظر الحساب. |
| `.سيرفر` أو `.داشبورد` أو `.لوحة` | عرض معلومات السيرفر أو لوحة التحكم. |

> الأوامر الإدارية مخصصة للأونر فقط، ويعتمد تشغيلها على اتصال البوت وتجهيز قاعدة البيانات والخدمات المطلوبة.

### 🚀 طريقة التشغيل السريع

```bash
# 1. تحميل المستودع
git clone https://github.com/YousefEl3lame/The-rossi-hitlar.git

# 2. الدخول إلى مجلد المشروع
cd The-rossi-hitlar

# 3. تثبيت المكتبات
npm install

# 4. ضبط متغيرات البيئة
# استخدم .env.example كمرجع، وضع القيم السرية في .env
# أو في إعدادات Environment Variables داخل الاستضافة.

# 5. تشغيل السيرفر
npm start

# تشغيل نقطة تشغيل بوت واتساب بشكل منفصل عند الحاجة
npm run bot
```

### ☁️ الاستضافة

- **رابط الاستضافة:** https://rossi-hitlar-new-production.up.railway.app
- أضف متغيرات البيئة السرية من إعدادات Railway.
- تأكد من حفظ ملفات الجلسة وقاعدة البيانات في تخزين دائم.
- ممنوع رفع مفاتيح API أو كلمات المرور أو بيانات جلسة واتساب إلى GitHub.

### 🛡️ ملفات الحماية

يحتوي المشروع على ملف قائمة الكلمات المسيئة:

```text
assets/
└── moderation/
    └── badwords.json
```

</div>

---

<div align="center">

  ## 👑 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹

  **POWER · INTELLIGENCE · CONTROL**

  <img src="https://img.shields.io/badge/ROSSI%20%26%20HITLAR-Official-dc143c?style=for-the-badge" alt="ROSSI & HITLAR Official" />

  <br /><br />

  **Developed with ❤️ for 𝑹𝑶𝑺𝑺𝑰&𝑯𝑰𝑻𝑳𝑨𝑹**

  <sub>© ROSSI & HITLAR — All Rights Reserved.</sub>

</div>
