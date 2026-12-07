// Создать администратора (или выдать роль ADMIN существующему пользователю).
// Пароль спрашивается скрытым вводом в терминале — не передаётся аргументом и не попадает в историю shell.
//
//   node scripts/create-admin.js --email=me@example.com --first=Имя --last=Фамилия
//
// Если пользователь с таким email уже есть — добавляет ему роль ADMIN и (по желанию) меняет пароль.
require('dotenv').config({ override: true });
const readline = require('readline');
const userRepo = require('../v2/repositories/user.repo');
const prisma = require('../v2/lib/prisma');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=').trim();

// Один readline на весь скрипт: второй интерфейс не получил бы уже прочитанный ввод.
let rl = null;
let muted = false;
function askHidden(question, { hidden = true } = {}) {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (str) => { if (!muted) rl.output.write(str); };
  }
  return new Promise((resolve) => {
    rl.output.write(question);
    muted = hidden;
    rl.question('', (answer) => { muted = false; rl.output.write('\n'); resolve(answer); });
  });
}

async function askPassword() {
  if (!process.stdin.isTTY) throw new Error('Запустите в интерактивном терминале (нужен скрытый ввод пароля).');
  const p1 = await askHidden('Пароль (мин. 8 символов): ');
  if (p1.length < 8) throw new Error('Пароль короче 8 символов.');
  const p2 = await askHidden('Повторите пароль: ');
  if (p1 !== p2) throw new Error('Пароли не совпадают.');
  return p1;
}

(async () => {
  const email = arg('email').toLowerCase();
  const firstName = arg('first');
  const lastName = arg('last');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Укажите --email=...');

  const existing = await userRepo.findByEmail(email);
  if (existing) {
    const roles = Array.from(new Set([...(existing.roles || []), 'ADMIN']));
    await userRepo.updateRoles(existing._id, roles);
    await prisma().user.update({ where: { id: String(existing._id) }, data: { emailVerified: true } });
    console.log(`Пользователь ${email} уже существует — роли: ${roles.join(', ')}.`);
    const change = await askHidden('Сменить пароль? (y/N): ', { hidden: false });
    if (/^y/i.test(change)) {
      await userRepo.updatePassword(existing._id, await askPassword());
      console.log('Пароль обновлён.');
    }
    return;
  }

  if (!firstName || !lastName) throw new Error('Для нового пользователя укажите --first=... и --last=...');
  const password = await askPassword();
  const user = await userRepo.create({
    firstName, lastName, email, password, roles: ['USER', 'ADMIN'], emailVerified: true,
  });
  console.log(`Администратор создан: ${user.email} (id ${user._id}, roles ${user.roles.join(', ')}).`);
})()
  .catch((e) => { console.error('Ошибка:', e.message); process.exitCode = 1; })
  .finally(() => { if (rl) rl.close(); return prisma().$disconnect(); });
