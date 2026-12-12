
import React, { useState, useEffect, useId, useRef } from 'react';

interface PresetInputProps {
  label: string;
  value: number;
  onChange: (val: number) => void;
  min?: number;
  max?: number;
  presets?: number[];
}

const PresetInput: React.FC<PresetInputProps> = ({ 
  label, 
  value, 
  onChange, 
  min = 1, 
  max = 50,
  presets = [2, 3, 4, 6, 8]
}) => {
  const inputId = useId();
  // Local state to handle the input text.
  // This allows the user to have an empty input string (while typing)
  // without the parent forcing it back to a number immediately.
  const [textValue, setTextValue] = useState(value.toString());
  
  // We track the last value we successfully emitted to the parent.
  // This prevents the useEffect from overwriting the user's typing
  // if the parent re-renders with the same value we just sent.
  const lastEmitted = useRef(value);

  useEffect(() => {
    // Only update local text if the prop value has changed externally
    // (e.g., via Reset button or Preset click) AND it's different 
    // from what we last told the parent.
    if (value !== lastEmitted.current) {
      setTextValue(value.toString());
      lastEmitted.current = value;
    }
  }, [value]);

  const clamp = (n: number) => Math.min(Math.max(n, min), max);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setTextValue(val);

    // If empty, we don't emit a change yet, letting the user type.
    if (val === '') return;

    const parsed = parseInt(val, 10);
    if (!isNaN(parsed)) {
      // Clamp what we emit upstream so out-of-range keystrokes (e.g. typing
      // "500") never trigger massive DOM grids or invalid canvas slices, while
      // leaving textValue untouched until blur so typing stays smooth.
      const clamped = clamp(parsed);
      if (clamped !== lastEmitted.current) {
        lastEmitted.current = clamped;
        onChange(clamped);
      }
    }
  };

  const handleBlur = () => {
    const parsed = parseInt(textValue, 10);
    const clamped = isNaN(parsed) ? min : clamp(parsed);

    setTextValue(clamped.toString());
    
    if (clamped !== lastEmitted.current) {
      lastEmitted.current = clamped;
      onChange(clamped);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label htmlFor={inputId} className="text-sm font-medium text-gray-700">
          {label}
        </label>
      </div>
      
      <div className="space-y-2">
        {/* Simplified Input */}
        <div className="relative">
            <input
                id={inputId}
                type="number"
                min={min}
                max={max}
                value={textValue}
                onChange={handleChange}
                onBlur={handleBlur}
                className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all outline-none font-medium text-gray-700 text-center"
                placeholder={min.toString()}
            />
        </div>

        {/* Presets */}
        <div className="flex flex-wrap gap-1.5">
            {presets.map(num => (
                <button
                    key={num}
                    type="button"
                    onClick={() => {
                        // Directly update parent logic
                        lastEmitted.current = num;
                        setTextValue(num.toString());
                        onChange(num);
                    }}
                    className={`
                        text-xs px-2.5 py-1.5 rounded-md font-medium transition-all border
                        ${value === num 
                            ? 'bg-indigo-100 text-indigo-700 border-indigo-200 shadow-sm ring-1 ring-indigo-200' 
                            : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                        }
                    `}
                >
                    {num}
                </button>
            ))}
        </div>
      </div>
    </div>
  );
};

export default PresetInput;
