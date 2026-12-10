async function payload(response) {
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { code: data.code, detail: data.detail });
  return data;
}

export async function get(path, signal) {
  return payload(await fetch('/api/' + path, { signal }));
}

export async function send(path, input) {
  const target = '/api/' + path;
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Counter-Request': crypto.randomUUID() },
    body: JSON.stringify(input),
  };
  let response;
  try {
    response = await fetch(target, options);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    response = await fetch(target, options);
  }
  return payload(response);
}
