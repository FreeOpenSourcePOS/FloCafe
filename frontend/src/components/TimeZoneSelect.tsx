'use client';

import { useMemo } from 'react';
import { listTimeZones, isValidTimeZone } from '@/lib/countries';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';

interface TimeZoneSelectProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}

/** IANA timezone select backed by Intl.supportedValuesOf('timeZone'),
 * with fallback preservation for legacy aliases. */
export function TimeZoneSelect({
  value,
  onChange,
  id,
  className,
  placeholder,
  disabled,
  ariaLabel,
}: TimeZoneSelectProps) {
  const options = useMemo(() => {
    const zones = listTimeZones();
    if (value && isValidTimeZone(value) && !zones.includes(value)) {
      return [...zones, value].sort();
    }
    return zones;
  }, [value]);

  const preservePaddingHeight = Boolean(
    className && /\bpy-/.test(className) && !/\b(?:h|min-h)-/.test(className),
  );

  return (
    <Select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(preservePaddingHeight && 'h-auto', className)}
      disabled={disabled}
      aria-label={ariaLabel}
      dir="ltr"
    >
      {placeholder && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {options.map((zone) => (
        <option key={zone} value={zone}>
          {zone}
        </option>
      ))}
    </Select>
  );
}
