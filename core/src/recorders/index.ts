import type { RecorderBrand } from '../db/schema.js';
import { dahuaDriver } from './dahua.js';
import { genericDriver } from './generic.js';
import { hikvisionDriver } from './hikvision.js';
import type { RecorderDriver } from './types.js';

const drivers: Record<RecorderBrand, RecorderDriver> = {
  dahua: dahuaDriver,
  hikvision: hikvisionDriver,
  generic: genericDriver,
};

export const recorderBrands = Object.keys(drivers) as RecorderBrand[];

export function getDriver(brand: RecorderBrand): RecorderDriver {
  return drivers[brand] ?? genericDriver;
}

export * from './types.js';
