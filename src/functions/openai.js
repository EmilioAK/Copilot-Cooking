import { app } from '@azure/functions';
import { AzureOpenAI } from 'openai';

app.http('openai', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (_req, context) => {
    const client = new AzureOpenAI({
      endpoint: process.env.AZURE_OPENAI_ENDPOINT,
      apiKey: process.env.AZURE_OPENAI_API_KEY,
      apiVersion: process.env.AZURE_OPENAI_APIVERSION || '2024-05-01-preview',
      deployment: process.env.AZURE_OPENAI_DEPLOYMENT
    });

    try {
      const result = await client.chat.completions.create({
        model: process.env.AZURE_OPENAI_DEPLOYMENT,
        messages: [
          { role: 'system', content: 'You are a helpful assistant.' },
          { role: 'user', content: 'Does Azure OpenAI support customer managed keys?' },
          { role: 'assistant', content: 'Yes, customer managed keys are supported by Azure OpenAI?' },
          { role: 'user', content: 'Do other Azure services support this too?' }
        ]
      });

      return { headers: { 'Content-Type': 'application/json' }, jsonBody: { choices: result.choices.map(c => c.message) } };
    } catch (err) {
      context.error(err);
      return { status: 500, jsonBody: { error: 'Failed to call Azure OpenAI', detail: String(err?.message || err) } };
    }
  }
});
