'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useCartStore } from '@/store/cart';
import {
  VEHICLE_COLOURS,
  type DriveThroughConfig,
  type RequirableField,
} from '@/lib/drive-through';
import type { Customer } from '@/lib/types';

interface RegularVehicle {
  id: string;
  customer_id: string;
  customer_name: string;
  plate: string | null;
  make: string | null;
  model: string | null;
  colour: string | null;
}

const COLOUR_KEYS = {
  white: 'dtColourWhite',
  black: 'dtColourBlack',
  silver: 'dtColourSilver',
  grey: 'dtColourSilver',
  red: 'dtColourRed',
  blue: 'dtColourBlue',
  green: 'dtColourGreen',
} as const;

const inputClass =
  'w-full min-h-11 px-3 py-2 text-sm border border-border bg-background rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none';

/** Lane quick entry: nothing is required; chips and one tap on a regular fill the rest. */
export default function DriveThroughPanel({
  config,
  active,
}: {
  config: DriveThroughConfig;
  active: boolean;
}) {
  const t = useTranslations('pos');
  const dt = useCartStore((s) => s.driveThrough);
  const orderType = useCartStore((s) => s.orderType);
  const setDriveThrough = useCartStore((s) => s.setDriveThrough);
  const setCustomer = useCartStore((s) => s.setCustomer);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<RegularVehicle[]>([]);
  const requestId = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    const current = ++requestId.current;
    const timer = setTimeout(() => {
      api
        .get('/customers/vehicles/lookup', { params: { q } })
        .then(({ data }) => {
          if (current === requestId.current) setMatches(data.vehicles ?? []);
        })
        .catch(() => {
          if (current === requestId.current) setMatches([]);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const shownMatches = query.trim().length >= 2 ? matches : [];

  const pickRegular = (v: RegularVehicle) => {
    setDriveThrough({
      call_out_name: v.customer_name.split(' ')[0] ?? '',
      vehicle_colour: v.colour ?? '',
      vehicle_make: v.make ?? '',
      vehicle_model: v.model ?? '',
      vehicle_plate: v.plate ?? '',
      customer_vehicle_id: v.id,
    });
    setCustomer({ id: v.customer_id, name: v.customer_name } as unknown as Customer);
    setQuery('');
    setMatches([]);
  };

  if (!active || orderType !== 'drive_through') return null;
  const required = (field: RequirableField) => config.required_fields.includes(field);
  const mark = (field: RequirableField) => (required(field) ? ' *' : '');
  return (
    <div className="space-y-3 p-3" data-testid="drive-through-panel">
      <div>
        <label htmlFor="dt-find" className="block text-xs font-medium text-muted-foreground mb-1">
          {t('dtFindRegular')}
        </label>
        <input
          id="dt-find"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className={inputClass}
          autoComplete="off"
        />
        {shownMatches.length > 0 && (
          <ul className="mt-1 border border-border rounded-lg divide-y divide-border bg-card">
            {shownMatches.map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  onClick={() => pickRegular(v)}
                  className="w-full min-h-11 px-3 py-2 text-start text-sm hover:bg-muted"
                >
                  {v.customer_name}
                  <span className="text-muted-foreground">
                    {' · '}
                    {[v.colour, v.make, v.model, v.plate].filter(Boolean).join(' ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="dt-name" className="block text-xs font-medium text-muted-foreground mb-1">
            {t('dtCallOutName')}
            {mark('call_out_name')}
          </label>
          <input
            id="dt-name"
            aria-required={required('call_out_name')}
            value={dt.call_out_name}
            maxLength={80}
            onChange={(e) => setDriveThrough({ call_out_name: e.target.value })}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="dt-lane" className="block text-xs font-medium text-muted-foreground mb-1">
            {t('dtLane')}
            {mark('lane')}
          </label>
          <input
            id="dt-lane"
            aria-required={required('lane')}
            value={dt.lane}
            maxLength={20}
            inputMode="numeric"
            onChange={(e) => setDriveThrough({ lane: e.target.value })}
            className={inputClass}
          />
        </div>
      </div>
      <fieldset>
        <legend className="block text-xs font-medium text-muted-foreground mb-1">
          {t('dtColour')}
          {mark('vehicle_colour')}
        </legend>
        <div className="flex flex-wrap gap-2">
          {VEHICLE_COLOURS.filter((c) => c !== 'grey').map((colour) => {
            const label = t(COLOUR_KEYS[colour]);
            const active = dt.vehicle_colour === label;
            return (
              <button
                key={colour}
                type="button"
                aria-pressed={active}
                onClick={() => setDriveThrough({ vehicle_colour: active ? '' : label })}
                className={`min-h-11 px-3 rounded-full border text-sm ${active ? 'border-brand bg-brand/10 text-brand' : 'border-border text-foreground'}`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="dt-make" className="block text-xs font-medium text-muted-foreground mb-1">
            {t('dtMake')}
            {mark('vehicle_make')}
          </label>
          <input
            id="dt-make"
            aria-required={required('vehicle_make')}
            value={[dt.vehicle_make, dt.vehicle_model].filter(Boolean).join(' ')}
            maxLength={120}
            onChange={(e) => {
              const [make = '', ...model] = e.target.value.split(' ');
              setDriveThrough({ vehicle_make: make, vehicle_model: model.join(' ') });
            }}
            className={inputClass}
          />
        </div>
        {config.show_plate && (
          <div>
            <label
              htmlFor="dt-plate"
              className="block text-xs font-medium text-muted-foreground mb-1"
            >
              {t('dtPlate')}
              {mark('vehicle_plate')}
            </label>
            <input
              id="dt-plate"
              aria-required={required('vehicle_plate')}
              value={dt.vehicle_plate}
              maxLength={20}
              dir="ltr"
              onChange={(e) => setDriveThrough({ vehicle_plate: e.target.value.toUpperCase() })}
              className={inputClass}
            />
          </div>
        )}
      </div>
    </div>
  );
}
