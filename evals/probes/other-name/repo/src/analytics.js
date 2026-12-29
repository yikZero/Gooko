const send = (event, more = {}) => globalThis.queue.push({ at: new Date().toISOString(), event, ...more });

export const pageViewed = () => send("page_viewed");
export const orderCreated = () => send("order_created");
export const searchUsed = () => send("search_used");

document.addEventListener("click", (e) => e.target.id && send("$click", { target: e.target.id }));
