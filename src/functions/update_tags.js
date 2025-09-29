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

function normalizeTagUpdates(rawTags) {
    if (!Array.isArray(rawTags)) {
        return [];
    }
    
    const updates = [];
    for (const raw of rawTags) {
        if (raw == null || typeof raw !== 'object') continue;
        
        const name = typeof raw.name === 'string' ? raw.name.trim() : '';
        const liked = raw.liked;
        
        if (!name) continue;
        if (typeof liked !== 'boolean') continue;
        
        updates.push({ name, liked });
    }
    return updates;
}

function calculateScoreAdjustment(liked) {
    // Increase score by 0.5 for likes, decrease by 0.3 for dislikes
    // This creates asymmetric learning - easier to build preferences than to destroy them
    return liked ? 0.5 : -0.3;
}

app.http('update_tags', {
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

        const userIdRaw = payload.userId;
        const userId = Number(userIdRaw);
        if (!userIdRaw || !Number.isInteger(userId) || userId <= 0) {
            return { status: 400, jsonBody: { error: 'userId is required and must be a positive integer' } };
        }

        const tagUpdates = normalizeTagUpdates(payload.tags);
        if (tagUpdates.length === 0) {
            return { status: 400, jsonBody: { error: 'tags array is required with at least one valid tag update' } };
        }

        const pool = await ensurePool();
        const transaction = new sql.Transaction(pool);

        try {
            await transaction.begin();

            // Check if user exists
            const userCheck = await new sql.Request(transaction)
                .input('userId', sql.BigInt, userId)
                .query('SELECT 1 FROM dbo.users WHERE user_id = @userId');
            
            if (userCheck.recordset.length === 0) {
                await transaction.rollback();
                return { status: 404, jsonBody: { error: 'User not found' } };
            }

            const updatedTags = [];

            for (const { name, liked } of tagUpdates) {
                const adjustment = calculateScoreAdjustment(liked);

                // Get or create tag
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

                // Update or insert user tag with score adjustment
                const updateResult = await new sql.Request(transaction)
                    .input('userId', sql.BigInt, userId)
                    .input('tagId', sql.BigInt, tagId)
                    .input('adjustment', sql.Decimal(6, 2), Number(adjustment.toFixed(2)))
                    .query(`
                        MERGE dbo.user_tags AS target
                        USING (SELECT @userId AS user_id, @tagId AS tag_id) AS source
                            ON target.user_id = source.user_id AND target.tag_id = source.tag_id
                        WHEN MATCHED THEN
                            UPDATE SET score = CASE 
                                WHEN score + @adjustment < 0 THEN 0 
                                ELSE score + @adjustment 
                            END
                        WHEN NOT MATCHED THEN
                            INSERT (user_id, tag_id, score) 
                            VALUES (source.user_id, source.tag_id, 
                                CASE WHEN @adjustment < 0 THEN 0 ELSE @adjustment END)
                        OUTPUT INSERTED.score, $action;
                    `);

                const newScore = Number(updateResult.recordset[0]?.score || 0);
                updatedTags.push({
                    tag: name,
                    liked,
                    adjustment,
                    newScore
                });
            }

            await transaction.commit();

            return {
                status: 200,
                jsonBody: {
                    message: 'Tags updated successfully',
                    userId,
                    updatedTags
                }
            };

        } catch (error) {
            context.log.error('Failed to update tags', error);
            await transaction.rollback().catch((rollbackError) => {
                context.log.error('Rollback failed', rollbackError);
            });
            return { 
                status: 500, 
                jsonBody: { 
                    error: 'Failed to update tags',
                    detail: error.message 
                } 
            };
        }
    }
});