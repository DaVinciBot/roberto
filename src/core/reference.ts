import { randomUUID } from 'node:crypto';

/** Référence courte qui relie une alerte, une réponse et les journaux. */
export const newReference = (): string => randomUUID().slice(0, 8);
