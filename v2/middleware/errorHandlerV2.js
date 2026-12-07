// v2/middleware/errorHandlerV2.js

const { ApiError } = require('../utils/apiError');

/**
 * Приводит любую ошибку к единому ответу { msg, code, details? } с правильным статусом:
 *   ApiError                 -> её statusCode/code
 *   Prisma P2002 (unique)    -> 409
 *   Prisma P2025 (не найдено)-> 404
 *   Prisma P2023/P2007       -> 400 (некорректное значение/формат поля)
 *   PrismaClientValidationError -> 400
 *   битый JSON в теле        -> 400
 *   всё остальное            -> 500 без деталей (подробности только в логе сервера)
 */
/**
 * Переводит итоговое сообщение по коду ошибки через переводчик запроса (res.req.t).
 * Ключ: api.errors.<CODE>; defaultValue — исходный английский текст (на случай, если
 * перевод/переводчик недоступен). В перевод прокидываются поля из extra для интерполяции.
 * res.req может отсутствовать (ошибка до роутинга) — тогда возвращаем defaultValue как есть.
 */
const localize = (res, code, defaultValue, extra) => {
    const t = res && res.req && res.req.t;
    if (!t) return defaultValue;
    return t(`api.errors.${code}`, { defaultValue, ...(extra || {}) });
};

const toResponse = (error, res) => {
    if (error instanceof ApiError) {
        return {
            status: error.statusCode,
            body: { msg: localize(res, error.code, error.message), code: error.code, details: error.details },
        };
    }
    // Ошибки Prisma (известные коды запроса): https://www.prisma.io/docs/orm/reference/error-reference
    if (error && typeof error.code === 'string' && /^P\d{4}$/.test(error.code)) {
        if (error.code === 'P2002') {
            const target = error.meta && (error.meta.target || (error.meta.driverAdapterError && error.meta.driverAdapterError.cause && error.meta.driverAdapterError.cause.constraint && error.meta.driverAdapterError.cause.constraint.fields));
            const list = (Array.isArray(target) ? target.join(', ') : target) || 'unique field';
            const def = `Duplicate value for: ${list}.`;
            return { status: 409, body: { msg: localize(res, 'DUPLICATE', def, { fields: list }), code: 'DUPLICATE' } };
        }
        if (error.code === 'P2025') {
            return { status: 404, body: { msg: localize(res, 'NOT_FOUND', 'Resource not found.'), code: 'NOT_FOUND' } };
        }
        if (error.code === 'P2023' || error.code === 'P2007') {
            return { status: 400, body: { msg: localize(res, 'INVALID_ID', 'Invalid value.', { path: '' }), code: 'INVALID_ID' } };
        }
    }
    // Значение неподходящего типа/формата дошло до Prisma (раньше это ловила mongoose-валидация) — 400, без деталей схемы
    if (error && error.name === 'PrismaClientValidationError') {
        return { status: 400, body: { msg: localize(res, 'VALIDATION_ERROR', 'Validation failed.'), code: 'VALIDATION_ERROR' } };
    }
    if (error && error.type === 'entity.parse.failed') {
        return { status: 400, body: { msg: localize(res, 'MALFORMED_JSON', 'Malformed JSON in request body.'), code: 'MALFORMED_JSON' } };
    }
    // Ошибки со statusCode < 500 (как в digitizer.service) — ожидаемые, их текст можно отдать
    if (error && error.statusCode && error.statusCode < 500) {
        return { status: error.statusCode, body: { msg: localize(res, 'REQUEST_ERROR', error.message), code: 'REQUEST_ERROR' } };
    }
    if (error && error.statusCode >= 500 && error.statusCode !== 500) {
        return { status: error.statusCode, body: { msg: localize(res, 'UPSTREAM_ERROR', error.message), code: 'UPSTREAM_ERROR' } };
    }
    return { status: 500, body: { msg: localize(res, 'INTERNAL_ERROR', 'An unexpected server error occurred.'), code: 'INTERNAL_ERROR' } };
};

const sendError = (error, res) => {
    const { status, body } = toResponse(error, res);
    if (status >= 500) console.error('V2 Controller Error:', error);
    if (body.details === undefined) delete body.details;
    res.status(status).json(body);
};

/** Обёртка контроллера: ловит исключения (в т.ч. из async) и отвечает единым форматом. */
const errorHandler = (handler) => async (req, res, next) => {
    try {
        await handler(req, res, next);
    } catch (error) {
        sendError(error, res);
    }
};

/** Express error-middleware для /api/v2: ошибки до контроллера (битый JSON и т.п.). */
errorHandler.middleware = (error, req, res, next) => {
    if (res.headersSent) return next(error);
    sendError(error, res);
};

module.exports = errorHandler;
