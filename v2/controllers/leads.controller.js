// leads.controller.js — заявки на пробное (Leads).
// Публичный приём с сайта клуба (антиспам) + кабинет владельца (список, смена статуса).

const leadsRepo = require('../repositories/leads.repo');
const clubRepo = require('../repositories/club.repo');
const coachRepo = require('../repositories/coach.repo');
const userRepo = require('../repositories/user.repo');
const siteSettingsRepo = require('../repositories/siteSettings.repo');
const { cleanOffer } = require('./site.controller');
const { getClient: getRedis } = require('../services/play/redis');
const { notify } = require('../services/notify');
const { stripTags } = require('../services/sitePage.service');

// Снимок предложения в заявке: вид + процент скидки (если скидка).
const offerSnapshot = (o) => ({ offerKind: o.kind, offerPercent: o.kind === 'discount' ? o.discountPercent : undefined });

const clean = (v, max) => stripTags(typeof v === 'string' ? v : '', max);
const LEVELS = ['new', 'rules', 'tournaments'];
const FORMATS = ['offline', 'online'];
// Как удобно связаться. Мессенджеры и звонок идут по номеру телефона, email — по почте.
const CHANNELS = ['telegram', 'whatsapp', 'phone', 'email'];
const PHONE_CHANNELS = ['telegram', 'whatsapp', 'phone'];

// Лимит частоты: 5 заявок/час/IP. Бэкенд работает кластером pm2 (несколько процессов), поэтому
// счётчик в Redis — общий для всех процессов. Без REDIS_URL (тесты/dev) — счётчик в памяти процесса.
const LEAD_LIMIT = Number(process.env.LEADS_RATE_LIMIT) || 5;
const LEAD_WINDOW_S = 60 * 60;
const hits = new Map();
const rateLimitedLocal = (ip) => {
  const now = Date.now();
  const since = now - LEAD_WINDOW_S * 1000;
  const arr = (hits.get(ip) || []).filter((t) => t > since);
  if (arr.length >= LEAD_LIMIT) { hits.set(ip, arr); return true; }
  arr.push(now); hits.set(ip, arr);
  return false;
};
const rateLimited = async (ip) => {
  const redis = getRedis();
  if (!redis) return rateLimitedLocal(ip);
  try {
    const key = `leads:rate:${ip}`;
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, LEAD_WINDOW_S);
    return n > LEAD_LIMIT;
  } catch {
    return rateLimitedLocal(ip); // Redis недоступен — не роняем приём заявок
  }
};

// Контакты: email — обычная форма адреса; телефон — цифры с допустимыми разделителями, 7–15 цифр (E.164).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const validEmail = (v) => EMAIL_RE.test(v);
const validPhone = (v) => /^\+?[\d\s().-]+$/.test(v) && (v.match(/\d/g) || []).length >= 7 && (v.match(/\d/g) || []).length <= 15;

/** @route POST /api/v2/clubs/by-slug/:slug/leads — ПУБЛИЧНАЯ заявка на пробное. */
const createPublic = async (req, res) => {
  const b = req.body || {};

  // Honeypot: скрытое поле `company` заполняется только ботами — делаем вид, что приняли.
  if (b.company) return res.status(200).json({ ok: true });

  // req.ip учитывает trust proxy (server.js: 1 хоп — nginx). Сырой X-Forwarded-For подделывается клиентом,
  // и по его первому значению антиспам обходился сменой заголовка.
  const ip = String(req.ip || '');
  if (await rateLimited(ip)) return res.status(429).json({ msg: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });

  const club = await clubRepo.findActiveBySlug(String(req.params.slug || '').toLowerCase());
  if (!club) return res.status(404).json({ msg: 'Club not found.', code: 'CLUB_NOT_FOUND' });

  const name = clean(b.name, 120);
  const email = clean(b.email, 200);
  const phone = clean(b.phone, 40);
  if (!name) return res.status(422).json({ msg: 'Name is required.', code: 'VALIDATION_ERROR' });
  if (!email && !phone) return res.status(422).json({ msg: 'Provide an email or a phone number.', code: 'NO_CONTACT' });
  if (email && !validEmail(email)) return res.status(422).json({ msg: 'Enter a valid email address.', code: 'BAD_EMAIL' });
  if (phone && !validPhone(phone)) return res.status(422).json({ msg: 'Enter a valid phone number.', code: 'BAD_PHONE' });
  const contactChannel = CHANNELS.includes(b.contactChannel) ? b.contactChannel : '';
  if (PHONE_CHANNELS.includes(contactChannel) && !phone) return res.status(422).json({ msg: 'Provide a phone number for this contact method.', code: 'NO_PHONE' });
  if (contactChannel === 'email' && !email) return res.status(422).json({ msg: 'Provide an email for this contact method.', code: 'NO_EMAIL' });
  if (b.consent !== true && b.consent !== 'true') return res.status(422).json({ msg: 'Consent to data processing is required.', code: 'NO_CONSENT' });

  const who = b.who === 'child' ? 'child' : 'self';

  // Тренер (если заявка с профиля): coachUuid → user → coach этого клуба.
  let coachId;
  if (b.coachUuid) {
    const u = await userRepo.findByUuid(String(b.coachUuid));
    const coach = u && (await coachRepo.findByUser(u._id));
    if (coach && String(coach.club) === String(club._id)) coachId = coach._id;
  }

  const lead = await leadsRepo.create({
    club: club._id, source: 'site', pagePath: clean(b.pagePath, 300),
    who, name,
    childAge: who === 'child' && Number(b.childAge) ? Math.max(3, Math.min(99, Math.floor(Number(b.childAge)))) : undefined,
    email, phone,
    level: LEVELS.includes(b.level) ? b.level : '',
    format: FORMATS.includes(b.format) ? b.format : '',
    preferredTime: clean(b.preferredTime, 120),
    contactChannel,
    // Снимок предложения берём с сервера, а не от клиента: клуб видит, на какое предложение откликнулись.
    ...offerSnapshot(cleanOffer((await siteSettingsRepo.findByClub(club._id))?.offer)),
    coach: coachId,
    status: 'new',
    consent: { at: new Date(), ip },
  });

  // Уведомление владельцу (+ тренеру, если заявка к нему). Тип SYSTEM_ANNOUNCEMENT —
  // отдельный LEAD_CREATED добавим позже (чтобы сейчас не трогать enum в проде).
  const msg = `New trial request from ${name}`;
  const desc = email || phone;
  await notify({ recipient: club.owner, type: 'SYSTEM_ANNOUNCEMENT', message: msg, description: desc, link: '/club/leads', entity: { type: 'User', id: String(lead._id) } });
  if (coachId && b.coachUuid) {
    const u = await userRepo.findByUuid(String(b.coachUuid));
    if (u && String(u._id) !== String(club.owner)) {
      await notify({ recipient: u._id, type: 'SYSTEM_ANNOUNCEMENT', message: msg, description: desc, link: '/club/leads' });
    }
  }

  res.status(201).json({ ok: true });
};

/** @route GET /api/v2/leads?status= — список заявок активного клуба (владелец). */
const list = async (req, res) => {
  const status = req.query.status ? String(req.query.status) : undefined;
  const leads = await leadsRepo.listByClub(req.club, { status });
  res.json({ data: leads });
};

/** @route PATCH /api/v2/leads/:id — сменить статус/заметку (владелец). */
const update = async (req, res) => {
  const b = req.body || {};
  const patch = {};
  const STATUSES = ['new', 'contacted', 'trial_scheduled', 'trial_done', 'converted', 'lost'];
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return res.status(422).json({ msg: 'Invalid status.', code: 'VALIDATION_ERROR' });
    patch.status = b.status;
  }
  if (b.note !== undefined) patch.note = clean(b.note, 2000);
  if (b.lostReason !== undefined) patch.lostReason = clean(b.lostReason, 300);
  const lead = await leadsRepo.updateInClub(req.club, req.params.id, patch);
  if (!lead) return res.status(404).json({ msg: 'Lead not found.', code: 'LEAD_NOT_FOUND' });
  res.json({ data: lead });
};

module.exports = { createPublic, list, update };
