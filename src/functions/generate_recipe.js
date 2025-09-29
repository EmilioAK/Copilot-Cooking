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

function takeRandom(items, count) {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr.slice(0, Math.min(count, arr.length));
}

app.http('generate_recipe', {
    methods: ['GET'],
    authLevel: 'anonymous',
    handler: async (request, context) => {
        if (!sqlConnString) {
            return { status: 500, jsonBody: { error: 'SQL connection string not configured' } };
        }

        const userIdRaw = request.query.get('userId') ?? request.query.get('userID');
        const userId = Number(userIdRaw);
        if (!userIdRaw || !Number.isInteger(userId) || userId <= 0) {
            return { status: 400, jsonBody: { error: 'userId query parameter is required and must be a positive integer' } };
        }

        try {
            const pool = await ensurePool();
            const result = await pool.request()
                .input('userId', sql.BigInt, userId)
                .query(`
                    SELECT t.tag, ut.score
                    FROM dbo.user_tags AS ut
                    INNER JOIN dbo.tags AS t ON t.tag_id = ut.tag_id
                    WHERE ut.user_id = @userId
                    ORDER BY ut.score DESC, t.tag ASC;
                `);

            const tags = result.recordset.map(row => ({
                tag: row.tag,
                score: Number(row.score)
            }));

            const topTags = tags.slice(0, 3);
            const remainder = tags.slice(3);
            const randomTags = takeRandom(remainder, 3);

            return {
                status: 200,
                jsonBody: {
                    userId,
                    topTags,
                    randomTags
                }
            };
        } catch (error) {
            context.log.error('Failed to fetch tags for recipe generation', error);
            return { status: 500, jsonBody: { error: 'Failed to generate recipe tags' } };
        }
    }
});