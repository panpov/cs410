// The function URL is not a secret. It ships in the extension. The function
// decides who can submit, and the database rules allow no client reads or writes.
const SHARE_FUNCTION_URL = "https://us-east1-ai-traffic-app-d5404.cloudfunctions.net/submit";

export { SHARE_FUNCTION_URL };
