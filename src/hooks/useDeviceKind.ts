import { useState } from 'react';
import { detectCurrentDevice, type DeviceInfo } from '@/lib/deviceKind';

/** The visitor's device, read once per mount (a browser does not change kind mid-visit). */
export function useDeviceKind(): DeviceInfo {
  const [info] = useState<DeviceInfo>(() => detectCurrentDevice());
  return info;
}
