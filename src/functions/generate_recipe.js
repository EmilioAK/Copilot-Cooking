const { app } = require('@azure/functions');
const sql = require('mssql');
const { AzureOpenAI } = require('openai');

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

function createRecipePrompt(topTags, randomTags, macros) {
    const allTags = [...topTags.map(t => t.tag), ...randomTags.map(t => t.tag)];
    const tagList = allTags.join(', ');
    
    let macroInfo = '';
    if (macros) {
        macroInfo = `\n\nTarget nutritional goals:
- Calories: ${macros.calories}
- Protein: ${macros.protein_g}g
- Fat: ${macros.fat_g}g
- Carbohydrates: ${macros.carbs_g}g`;
    }

    return `You are a professional chef and nutritionist. Create a delicious and nutritious recipe that incorporates the following food preferences and ingredients: ${tagList}.

${macroInfo}

Please provide a complete recipe with:
1. Recipe name
2. Prep time and cook time
3. Servings
4. Ingredients list with quantities
5. Step-by-step cooking instructions
6. Estimated nutritional information per serving (calories, protein, fat, carbs)
7. Any helpful cooking tips

Make the recipe practical for home cooking and ensure it highlights the specified ingredients/preferences while being balanced and flavorful.`;
}

async function generateRecipeWithAI(topTags, randomTags, macros, context) {
    const client = new AzureOpenAI({
        endpoint: process.env.AZURE_OPENAI_ENDPOINT,
        apiKey: process.env.AZURE_OPENAI_API_KEY,
        apiVersion: process.env.AZURE_OPENAI_APIVERSION || '2024-05-01-preview',
        deployment: process.env.AZURE_OPENAI_DEPLOYMENT
    });

    const prompt = createRecipePrompt(topTags, randomTags, macros);

    try {
        const result = await client.chat.completions.create({
            model: process.env.AZURE_OPENAI_DEPLOYMENT,
            messages: [
                { 
                    role: 'system', 
                    content: 'You are a professional chef and nutritionist who creates personalized recipes based on user preferences and dietary goals. Always provide complete, practical recipes with accurate nutritional estimates.' 
                },
                { role: 'user', content: prompt }
            ],
            max_tokens: 1500,
            temperature: 0.7
        });

        return result.choices[0]?.message?.content || 'Failed to generate recipe content';
    } catch (err) {
        context.log.error('Failed to call Azure OpenAI for recipe generation', err);
        throw new Error(`Failed to generate recipe: ${err.message}`);
    }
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
            
            // Fetch user tags
            const tagsResult = await pool.request()
                .input('userId', sql.BigInt, userId)
                .query(`
                    SELECT t.tag, ut.score
                    FROM dbo.user_tags AS ut
                    INNER JOIN dbo.tags AS t ON t.tag_id = ut.tag_id
                    WHERE ut.user_id = @userId
                    ORDER BY ut.score DESC, t.tag ASC;
                `);

            if (tagsResult.recordset.length === 0) {
                return { status: 404, jsonBody: { error: 'No tags found for this user' } };
            }

            const tags = tagsResult.recordset.map(row => ({
                tag: row.tag,
                score: Number(row.score)
            }));

            // Fetch user macros for nutritional targeting
            const macrosResult = await pool.request()
                .input('userId', sql.BigInt, userId)
                .query(`
                    SELECT calories, protein_g, fat_g, carbs_g
                    FROM dbo.macros
                    WHERE user_id = @userId;
                `);

            const macros = macrosResult.recordset[0] || null;

            const topTags = tags.slice(0, 3);
            const remainder = tags.slice(3);
            const randomTags = takeRandom(remainder, 3);

            // Generate recipe using OpenAI
            const recipeContent = await generateRecipeWithAI(topTags, randomTags, macros, context);

            return {
                status: 200,
                jsonBody: {
                    userId,
                    topTags,
                    randomTags,
                    macros,
                    recipe: recipeContent
                }
            };
        } catch (error) {
            context.log.error('Failed to generate recipe', error);
            return { 
                status: 500, 
                jsonBody: { 
                    error: 'Failed to generate recipe',
                    detail: error.message 
                } 
            };
        }
    }
});