import { deployment } from '../server/deployment.ts';

export default {fetch: deployment(process.env)};
