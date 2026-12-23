const THINK_TAG = /<(\/?)\s*think\s*>/gi;

export function escapeThinkTags(text: string): string {
  return text.replace(THINK_TAG, (_m, slash: string) => `&lt;${slash}think&gt;`);
}
