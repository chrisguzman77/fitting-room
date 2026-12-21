import { useState } from 'react';
import { WindowControls } from './WindowControls';
import { conditionIcon, fetchForecast, forecastErrorMessage } from '../api/weather';
import { addDays, daysBetween, relativeDayLabel, toDateKey } from '../dates';
import './ForecastWindow.css';

// Open-Meteo only forecasts about two weeks ahead.
export const FORECAST_DAYS = 15;

// The small "forecast" window above the dressing room. The person taps to check, so the browser
// only asks for their location then. StyleMe keeps the date and the forecast it uses for outfits.
export default function ForecastWindow({ date, onDateChange, forecast, onForecast }) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  const today = toDateKey();
  const offset = daysBetween(today, date);
  const inRange = offset >= 0 && offset < FORECAST_DAYS;

  async function check() {
    if (checking || !inRange) return;
    setChecking(true);
    setError('');
    try {
      onForecast(await fetchForecast(date));
    } catch (err) {
      setError(forecastErrorMessage(err));
    } finally {
      setChecking(false);
    }
  }

  return (
    <section className="forecast-window" aria-labelledby="forecast-window-title">
      <div className="fw-bar">
        <span id="forecast-window-title">☁️ forecast</span>
        <WindowControls />
      </div>
      <div className="fw-body">
        <div className="dr-forecast">
          {forecast ? (
            <span className="dr-forecast-chip">
              {conditionIcon(forecast.condition)} {relativeDayLabel(forecast.date, today)} · {Math.round(forecast.high)}° /{' '}
              {Math.round(forecast.low)}°F
              {typeof forecast.rainChance === 'number' && ` · ${forecast.rainChance}% rain`}
              <button type="button" aria-label="Stop using the forecast" onClick={() => onForecast(null)}>
                ×
              </button>
            </span>
          ) : (
            <>
              <label className="visually-hidden" htmlFor="forecast-date">
                Forecast date
              </label>
              <input
                id="forecast-date"
                type="date"
                className="fw-date-input"
                min={today}
                max={addDays(today, FORECAST_DAYS - 1)}
                value={date}
                disabled={checking}
                onChange={(event) => {
                  setError('');
                  onDateChange(event.target.value);
                }}
              />
              <button type="button" className="od-chip fw-check" onClick={check} disabled={checking || !inRange} aria-busy={checking}>
                {checking ? 'Checking…' : '📍 Check forecast'}
              </button>
            </>
          )}
        </div>
        {!forecast && !inRange && (
          <p className="fw-hint">Forecasts only go about two weeks ahead. Describe the weather instead.</p>
        )}
        {error && (
          <p className="od-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
