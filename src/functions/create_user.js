const { app } = require('@azure/functions');
const sql = require('mssql');

const sqlConnString = process.env.SQL_CONN;
let poolPromise;

function ensurePool() {
    if (!sqlConnString) {
        throw new Error('SQL_CONN is not configured');
    }
    if (!poolPromise) {
        poolPromise = sql.connect(sqlConnString);
    }
    return poolPromise;
}

function normalizeTags(rawTags) {
    if (!Array.isArray(rawTags)) {
        return [];
    }
    const seen = new Set();
    const tags = [];
    for (const raw of rawTags) {
        if (raw == null) continue;
        let name = '';
        let score = 1.0;

        if (typeof raw === 'string') {
            name = raw.trim();
        } else if (typeof raw === 'object') {
            if (typeof raw.name === 'string') {
                name = raw.name.trim();
            }
            if (raw.score != null) {
                const parsed = Number(raw.score);
                if (Number.isFinite(parsed)) {
                    score = parsed;
                }
            }
        }

        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push({ name, score });
    }
    return tags;
}

function validatePayload(payload) {
    const errors = [];
    const username = typeof payload.username === 'string' ? payload.username.trim() : '';
    if (!username) {
        errors.push('username is required');
    }

    const numericFields = {
        calories: payload.calories,
        protein: payload.protein,
        fat: payload.fat,
        carbs: payload.carbs,
    };
    const macros = {};

    for (const [key, value] of Object.entries(numericFields)) {
        const num = Number(value);
        if (!Number.isFinite(num)) {
            errors.push(`${key} must be a number`);
        } else if (num < 0) {
            errors.push(`${key} must be greater than or equal to 0`);
        } else {
            macros[key] = num;
        }
    }

    return { errors, username, macros };
}

app.http('create_user', {
    methods: ['POST'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        if (!sqlConnString) {
            return { status: 500, jsonBody: { error: 'SQL connection string not configured' } };
        }

        let payload = {};
        try {
            const rawBody = await request.text();
            payload = rawBody ? JSON.parse(rawBody) : {};
        } catch (err) {
            context.log.error('Failed to parse request body', err);
            return { status: 400, jsonBody: { error: 'Invalid JSON payload' } };
        }

        const { errors, username, macros } = validatePayload(payload);
        if (errors.length > 0) {
            return { status: 400, jsonBody: { errors } };
        }

        const tags = normalizeTags(payload.tags);
        const pool = await ensurePool();
        const transaction = new sql.Transaction(pool);

        try {
            await transaction.begin();

            const userResult = await new sql.Request(transaction)
                .input('username', sql.NVarChar(255), username)
                .query('INSERT INTO dbo.users (username) OUTPUT INSERTED.user_id VALUES (@username);');
            const userId = userResult.recordset[0].user_id;

            await new sql.Request(transaction)
                .input('userId', sql.BigInt, userId)
                .input('calories', sql.Int, Math.round(macros.calories))
                .input('protein', sql.Decimal(6, 1), Number(macros.protein.toFixed(1)))
                .input('fat', sql.Decimal(6, 1), Number(macros.fat.toFixed(1)))
                .input('carbs', sql.Decimal(6, 1), Number(macros.carbs.toFixed(1)))
                .query(`
                    INSERT INTO dbo.macros (user_id, calories, protein_g, fat_g, carbs_g)
                    VALUES (@userId, @calories, @protein, @fat, @carbs);
                `);

            for (const { name, score } of tags) {
                const tagIdResult = await new sql.Request(transaction)
                    .input('tag', sql.NVarChar(255), name)
                    .query(`
                        IF EXISTS (SELECT 1 FROM dbo.tags WHERE tag = @tag)
                            SELECT tag_id FROM dbo.tags WHERE tag = @tag;
                        ELSE
                        BEGIN
                            INSERT INTO dbo.tags (tag) VALUES (@tag);
                            SELECT SCOPE_IDENTITY() AS tag_id;
                        END
                    `);
                const tagId = Number(tagIdResult.recordset[0].tag_id);

                await new sql.Request(transaction)
                    .input('userId', sql.BigInt, userId)
                    .input('tagId', sql.BigInt, tagId)
                    .input('score', sql.Decimal(6, 2), Number(score.toFixed(2)))
                    .query(`
                        MERGE dbo.user_tags AS target
                        USING (SELECT @userId AS user_id, @tagId AS tag_id, @score AS score) AS source
                            ON target.user_id = source.user_id AND target.tag_id = source.tag_id
                        WHEN MATCHED THEN
                            UPDATE SET score = source.score
                        WHEN NOT MATCHED THEN
                            INSERT (user_id, tag_id, score) VALUES (source.user_id, source.tag_id, source.score);
                    `);
            }

            await transaction.commit();

            return {
                status: 201,
                jsonBody: {
                    message: 'ok',
                    userId,
                    tags: tags.map(({ name, score }) => ({ tag: name, score })),
                },
            };
        } catch (error) {
            context.log.error('Failed to create user', error);
            await transaction.rollback().catch((rollbackError) => {
                context.log.error('Rollback failed', rollbackError);
            });
            return { status: 500, jsonBody: { error: 'Failed to create user' } };
        }
    },
});