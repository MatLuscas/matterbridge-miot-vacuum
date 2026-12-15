/** All known models; the key is the value of "model" in the configuration. */
import { jonrP20Pro } from './jonrP20Pro.ts';
import type { ModelProfile } from './profile.ts';

export const DEFAULT_MODEL = 'jonr-p20-pro';

export const models: Readonly<Record<string, ModelProfile>> = {
  [DEFAULT_MODEL]: jonrP20Pro,
};
