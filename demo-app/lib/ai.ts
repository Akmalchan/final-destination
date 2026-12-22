import OpenAI from 'openai';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

const MAX_ATTEMPTS = 3;

type Message = { role: 'user' | 'assistant' | 'system'; content: string };

export async function askChef(messages: Message[]) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const res = await openai.chat.completions.create({
        model: 'gpt-5-mini',
        messages,
      });
      return res.choices[0].message.content ?? '';
    } catch (err) {
      if (attempt === MAX_ATTEMPTS - 1) throw err;
    }
  }
  return '';
}
