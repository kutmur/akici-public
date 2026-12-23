const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

export async function bufferedResponse(res: Response): Promise<Response> {
  if (res.body === null || NULL_BODY_STATUSES.has(res.status)) return res;
  const bytes = await res.arrayBuffer();
  return new Response(bytes, { status: res.status, statusText: res.statusText, headers: res.headers });
}
