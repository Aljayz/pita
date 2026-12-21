import { useEffect, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react-native";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useTheme } from "../theme/theme";

export interface DropdownOption<T extends string = string> {
  value: T;
  label: string;
  color?: string;
}

export interface DropdownSelectProps<T extends string> {
  title: string;
  value: T | null;
  options: readonly DropdownOption<T>[];
  onChange: (value: T | null) => void;
  placeholder?: string;
  allOptionLabel?: string;
  searchable?: boolean;
  disabled?: boolean;
  className?: string;
}

export function DropdownSelect<T extends string>({
  title,
  value,
  options,
  onChange,
  placeholder,
  allOptionLabel,
  searchable = false,
  disabled = false,
  className,
}: DropdownSelectProps<T>) {
  const { palette } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  useEffect(() => {
    if (!open || Platform.OS !== "web") return;
    const host = globalThis as unknown as {
      addEventListener?: (
        type: string,
        listener: (event: { key: string; preventDefault?: () => void }) => void,
      ) => void;
      removeEventListener?: (
        type: string,
        listener: (event: { key: string; preventDefault?: () => void }) => void,
      ) => void;
    };
    if (!host.addEventListener || !host.removeEventListener) return;
    const handleKeyDown = (event: { key: string; preventDefault?: () => void }) => {
      if (event.key === "Escape") {
        event.preventDefault?.();
        setOpen(false);
      }
    };
    host.addEventListener("keydown", handleKeyDown);
    return () => host.removeEventListener?.("keydown", handleKeyDown);
  }, [open]);

  const selected = options.find((option) => option.value === value) ?? null;
  const displayLabel =
    selected?.label ??
    (value === null
      ? allOptionLabel ?? placeholder ?? `Select ${title.toLowerCase()}`
      : String(value));
  const hasValue = selected !== null || (value === null && allOptionLabel !== undefined);
  const normalizedQuery = query.trim().toLowerCase();
  const filteredOptions = normalizedQuery
    ? options.filter((option) => option.label.toLowerCase().includes(normalizedQuery))
    : options;

  const close = () => setOpen(false);
  const select = (nextValue: T | null) => {
    onChange(nextValue);
    close();
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${displayLabel}`}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        className={`${className ?? ""} flex-row items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 active:opacity-80 disabled:opacity-60`}
      >
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          {selected?.color ? (
            <View
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: selected.color }}
            />
          ) : null}
          <Text
            className={`flex-1 text-sm font-semibold ${hasValue ? "text-ink" : "text-muted"}`}
            numberOfLines={1}
          >
            {displayLabel}
          </Text>
        </View>
        <ChevronDown size={16} color={palette.muted} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={close}
      >
        <View className="flex-1 justify-center bg-black/40 px-4 py-8">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Close ${title.toLowerCase()} options`}
            onPress={close}
            className="absolute inset-0"
          />
          <View
            accessibilityViewIsModal
            onStartShouldSetResponder={() => true}
            className="w-full max-w-sm self-center overflow-hidden rounded-2xl border border-line bg-surface"
            style={{ maxHeight: "80%" }}
          >
            <View className="flex-row items-center justify-between border-b border-line px-4 py-3.5">
              <Text className="text-base font-semibold text-ink">{title}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Close ${title.toLowerCase()} options`}
                hitSlop={8}
                onPress={close}
                className="h-9 w-9 items-center justify-center rounded-full active:bg-surface-muted"
              >
                <X size={18} color={palette.muted} />
              </Pressable>
            </View>

            {searchable ? (
              <View className="flex-row items-center gap-2 border-b border-line px-4 py-2.5">
                <Search size={15} color={palette.muted} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder={`Search ${title.toLowerCase()}`}
                  placeholderTextColor={palette.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  className="flex-1 py-1 text-sm text-ink"
                  accessibilityLabel={`Search ${title.toLowerCase()}`}
                />
                {query.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear search"
                    hitSlop={8}
                    onPress={() => setQuery("")}
                  >
                    <X size={14} color={palette.muted} />
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <ScrollView
              style={{ flexGrow: 0, flexShrink: 1 }}
              contentContainerStyle={{ paddingVertical: 4 }}
              keyboardShouldPersistTaps="handled"
              bounces={false}
            >
              {allOptionLabel !== undefined ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: value === null }}
                  onPress={() => select(null)}
                  className={`flex-row items-center gap-2.5 px-4 py-3 active:bg-surface-muted ${
                    value === null ? "bg-accent-soft" : ""
                  }`}
                >
                  <Text
                    className={`flex-1 text-sm ${
                      value === null ? "font-semibold text-accent" : "font-medium text-ink"
                    }`}
                    numberOfLines={1}
                  >
                    {allOptionLabel}
                  </Text>
                  {value === null ? (
                    <Check size={16} color={palette.accent} strokeWidth={2.4} />
                  ) : null}
                </Pressable>
              ) : null}

              {filteredOptions.map((option) => {
                const active = value === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => select(option.value)}
                    className={`flex-row items-center gap-2.5 px-4 py-3 active:bg-surface-muted ${
                      active ? "bg-accent-soft" : ""
                    }`}
                  >
                    {option.color ? (
                      <View
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: option.color }}
                      />
                    ) : null}
                    <Text
                      className={`flex-1 text-sm ${
                        active ? "font-semibold text-accent" : "font-medium text-ink"
                      }`}
                      numberOfLines={1}
                    >
                      {option.label}
                    </Text>
                    {active ? <Check size={16} color={palette.accent} strokeWidth={2.4} /> : null}
                  </Pressable>
                );
              })}

              {options.length === 0 ? (
                <Text className="px-4 py-6 text-center text-sm text-muted">
                  No options available
                </Text>
              ) : normalizedQuery && filteredOptions.length === 0 ? (
                <Text className="px-4 py-6 text-center text-sm text-muted">No matches found</Text>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
