// site.controller.js — публичные настройки сайта клуба (мульти-арендность #7, шаг 1).
// GET /api/v2/site/settings — ПУБЛИЧНЫЙ (без входа). Отдаёт бренд/тексты/соцсети активного клуба,
// чтобы страница входа, футер и шапка брали их из БД, а не из кода. Клуб определяется:
//   1) ?slug=<slug>            — для публичного сайта клуба /c/<slug> и окна входа /login?club=<slug>
//   2) заголовок X-Club-Id     — для залогиненного пользователя (активный клуб в консоли)
//   3) ничего не нашли         — платформенные дефолты (debiut), без чужого бренда
// Ответ ВСЕГДА валиден: пустые поля клуба заменяются нейтральными дефолтами платформы.

const { isValidId } = require('../lib/id');
const clubRepo = require('../repositories/club.repo'); // шов tenant (mongo|pg по TENANT_DB)
const siteSettingsRepo = require('../repositories/siteSettings.repo'); // шов content (mongo|pg по CONTENT_DB)
const membershipRepo = require('../repositories/clubMembership.repo'); // шов tenant

// Нейтральные дефолты платформы — то, что показывается БЕЗ клубного контекста.
// Никакого «Mind Over Board» и выдуманных цифр: факты и соцсети пусты, пока клуб их не заполнит.
const PLATFORM_DEFAULTS = {
    siteName: 'debiut',
    logoUrl: '',
    tagline: '',
    primaryColor: '#2B50E0',
    auth: { promoTitle: '', promoSubtitle: '', backgroundUrl: '', buttonColor: '', facts: [] },
    footer: { text: '', legalName: 'debiut', links: [] },
    socials: {},
    menu: [],
    theme: { mode: 'light' },
    offer: { kind: 'none' },
};

// Чистим соцсети от пустых значений, чтобы фронт не рисовал «пустые» иконки.
const cleanSocials = (s) => {
    const out = {};
    if (!s) return out;
    for (const [k, v] of Object.entries(s.toObject ? s.toObject() : s)) {
        if (v && String(v).trim()) out[k] = String(v).trim();
    }
    return out;
};

// Предложение клуба новичкам (что написано на кнопке записи и в форме). Политика клуба:
// бесплатное пробное, скидка на первое занятие, консультация или просто запись.
const OFFER_KINDS = ['none', 'free_trial', 'discount', 'consultation'];
const cleanOffer = (o) => {
    const kind = o && OFFER_KINDS.includes(o.kind) ? o.kind : 'none';
    const out = { kind };
    if (kind === 'discount') {
        const p = Math.floor(Number(o.discountPercent));
        out.discountPercent = p >= 1 && p <= 100 ? p : 50;
    }
    const note = o && typeof o.note === 'string' ? o.note.trim().slice(0, 160) : '';
    if (note) out.note = note;
    return out;
};

// Собираем безопасный публичный объект: сохранённые настройки клуба поверх дефолтов из Club,
// а те — поверх платформенных дефолтов. Отдаём только публичные поля бренда.
const buildPublic = (club, s) => {
    const base = PLATFORM_DEFAULTS;
    const facts = (s && Array.isArray(s.auth?.facts) ? s.auth.facts : [])
        .filter((f) => f && (f.value || f.label))
        .slice(0, 3)
        .map((f) => ({ value: f.value || '', label: f.label || '' }));
    return {
        clubId: club ? String(club._id) : null,
        slug: club ? club.slug : null,
        isClub: !!club,
        siteName: (s && s.siteName) || (club && club.name) || base.siteName,
        logoUrl: (s && s.logoUrl) || (club && club.logoUrl) || base.logoUrl,
        tagline: (s && s.tagline) || base.tagline,
        city: (club && club.city) || '',
        primaryColor: (club && club.brand && club.brand.primaryColor) || base.primaryColor,
        auth: {
            promoTitle: (s && s.auth?.promoTitle) || base.auth.promoTitle,
            promoSubtitle: (s && s.auth?.promoSubtitle) || base.auth.promoSubtitle,
            backgroundUrl: (s && s.auth?.backgroundUrl) || base.auth.backgroundUrl,
            buttonColor: (s && s.auth?.buttonColor) || base.auth.buttonColor,
            facts,
        },
        footer: {
            text: (s && s.footer?.text) || base.footer.text,
            legalName: (s && s.footer?.legalName) || (club && club.name) || base.footer.legalName,
            links: (s && Array.isArray(s.footer?.links) ? s.footer.links : [])
                .filter((l) => l && l.label && l.url)
                .map((l) => ({ label: l.label, url: l.url })),
        },
        socials: cleanSocials(s && s.socials),
        menu: (s && Array.isArray(s.menu) ? s.menu : [])
            .filter((m) => m && !m.hidden && m.label && m.path)
            .sort((a, b) => (a.order || 0) - (b.order || 0))
            .map((m) => ({ key: m.key || m.path, label: m.label, path: m.path })),
        theme: { mode: (s && s.theme?.mode === 'dark') ? 'dark' : 'light' },
        offer: cleanOffer(s && s.offer),
    };
};

/** @route GET /api/v2/site/settings — публичные настройки сайта активного клуба (или дефолты платформы). */
const getSettings = async (req, res) => {
    let club = null;

    const slug = req.query.slug ? String(req.query.slug).toLowerCase().trim() : '';
    if (slug) {
        club = await clubRepo.findActiveBySlug(slug);
    } else {
        // Без slug — пробуем активный клуб залогиненного пользователя (X-Club-Id, только для его клуба).
        const headerId = req.headers['x-club-id'];
        if (headerId && req.user && req.user.id && isValidId(String(headerId))) {
            const member = await membershipRepo.findActive(headerId, req.user.id);
            if (member) {
                club = await clubRepo.findActiveById(headerId);
            }
        }
    }

    // Неизвестный/чужой клуб → не 404, а платформенные дефолты (окно входа/футер всегда должны отрисоваться).
    const settings = club ? await siteSettingsRepo.findByClub(club._id) : null;
    res.json({ data: buildPublic(club, settings) });
};

// --- Редактирование настроек владельцем клуба (консоль) ------------------------------------------

const SOCIAL_KEYS = ['facebook', 'instagram', 'twitter', 'youtube', 'telegram'];

/** @route GET /api/v2/site/settings/admin — СЫРЫЕ сохранённые настройки активного клуба для формы.
 *  Требует входа и активного клуба (resolveClub). Возвращает что реально лежит в БД (пустое = пустое),
 *  плюс имя/цвет/лого клуба для предзаполнения. */
const getAdminSettings = async (req, res) => {
    const [club, s] = await Promise.all([
        clubRepo.findById(req.club),
        siteSettingsRepo.findByClub(req.club),
    ]);
    res.json({
        data: {
            club: { name: club?.name || '', slug: club?.slug || '', primaryColor: club?.brand?.primaryColor || '#2B50E0', logoUrl: club?.logoUrl || '', city: club?.city || '' },
            settings: s || null,
        },
    });
};

/** @route PATCH /api/v2/site/settings — сохранить настройки сайта активного клуба (только owner).
 *  Цвет пишем в Club.brand.primaryColor (его читает публичная витрина), остальное — в SiteSettings. */
const updateSettings = async (req, res) => {
    const b = req.body || {};
    const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

    // Настройки сайта (частичный upsert через шов). Вложенный патч: заданные подполя auth/footer/
    // socials накатываются поверх существующих (шов сохраняет соседние). undefined-поля не трогаем.
    const patch = {};
    if (b.siteName !== undefined) patch.siteName = str(b.siteName, 120);
    if (b.logoUrl !== undefined) patch.logoUrl = str(b.logoUrl, 500);
    if (b.tagline !== undefined) patch.tagline = str(b.tagline, 200);
    if (b.auth) {
        patch.auth = {};
        if (b.auth.promoTitle !== undefined) patch.auth.promoTitle = str(b.auth.promoTitle, 120);
        if (b.auth.promoSubtitle !== undefined) patch.auth.promoSubtitle = str(b.auth.promoSubtitle, 300);
        if (b.auth.backgroundUrl !== undefined) patch.auth.backgroundUrl = str(b.auth.backgroundUrl, 500);
        if (b.auth.buttonColor !== undefined) patch.auth.buttonColor = str(b.auth.buttonColor, 9);
        if (Array.isArray(b.auth.facts)) {
            patch.auth.facts = b.auth.facts
                .map((f) => ({ value: str(f?.value, 24) || '', label: str(f?.label, 48) || '' }))
                .filter((f) => f.value || f.label)
                .slice(0, 3);
        }
    }
    if (b.footer) {
        patch.footer = {};
        if (b.footer.text !== undefined) patch.footer.text = str(b.footer.text, 300);
        if (b.footer.legalName !== undefined) patch.footer.legalName = str(b.footer.legalName, 120);
    }
    if (b.socials && typeof b.socials === 'object') {
        patch.socials = {};
        for (const k of SOCIAL_KEYS) {
            if (b.socials[k] !== undefined) patch.socials[k] = str(b.socials[k], 300) || '';
        }
    }
    if (b.theme && typeof b.theme === 'object' && b.theme.mode !== undefined) {
        patch.theme = { mode: b.theme.mode === 'dark' ? 'dark' : 'light' };
    }

    if (b.offer && typeof b.offer === 'object') {
        // Скидку не подменяем молча: клуб должен рекламировать ровно тот процент, который выбрал.
        if (b.offer.kind === 'discount') {
            const p = Number(b.offer.discountPercent);
            if (!Number.isInteger(p) || p < 1 || p > 100 || b.offer.discountPercent === '' || b.offer.discountPercent == null) {
                return res.status(422).json({ msg: 'Discount must be a whole number from 1 to 100.', code: 'BAD_DISCOUNT' });
            }
        }
        patch.offer = cleanOffer(b.offer);
    }

    const settings = await siteSettingsRepo.upsertByClub(req.club, patch);

    // Цвет бренда — в документ клуба (его читает публичная витрина и шапка)
    let club;
    if (typeof b.primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.primaryColor.trim())) {
        club = await clubRepo.updateById(req.club, { brand: { primaryColor: b.primaryColor.trim() } });
    } else {
        club = await clubRepo.findById(req.club);
    }

    res.json({ data: { settings, public: buildPublic(club, settings) } });
};

module.exports = { getSettings, getAdminSettings, updateSettings, buildPublic, cleanOffer, PLATFORM_DEFAULTS };
