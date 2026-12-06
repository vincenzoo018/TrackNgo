<?php

namespace App\Support;

/**
 * People's names on accounts in proper case: "jUAN  dela CRUZ iii" → "Juan Dela Cruz III".
 *
 * Trimmed, one space between words, and in every word (and every part after a hyphen, apostrophe or period:
 * "Maria-Clara", "O'Brien", "Ma.Theresa") the first letter a capital and the rest small letters. Roman-numeral
 * suffixes after the first word stay in capitals, and a word typed with deliberate inner capitals ("McDonald",
 * "DeLeon") is kept as typed. Mirrors formatPersonName in resources/js/lib/form-rules.ts.
 */
final class PersonName
{
    /** The account name fields */
    public const FIELDS = ['first_name', 'middle_name', 'last_name'];

    private const ROMAN_NUMERAL = '/^(ii|iii|iv|v|vi|vii|viii|ix|x)$/iu';

    public static function format(string $name): string
    {
        $name = trim((string) preg_replace('/\s+/u', ' ', $name));
        if ($name === '') {
            return '';
        }

        $words = explode(' ', $name);
        foreach ($words as $i => $word) {
            if ($i > 0 && preg_match(self::ROMAN_NUMERAL, $word)) {
                $words[$i] = mb_strtoupper($word);
                continue;
            }
            $parts = preg_split("/([\\-'’.])/u", $word, -1, PREG_SPLIT_DELIM_CAPTURE) ?: [$word];
            $words[$i] = implode('', array_map(self::part(...), $parts));
        }

        return implode(' ', $words);
    }

    /** The name fields present in $input, formatted (for Request::merge before validation) */
    public static function formatFields(array $input): array
    {
        $formatted = [];
        foreach (self::FIELDS as $field) {
            if (isset($input[$field]) && is_string($input[$field])) {
                $formatted[$field] = self::format($input[$field]);
            }
        }

        return $formatted;
    }

    private static function part(string $part): string
    {
        if ($part === '') {
            return '';
        }
        $first = mb_substr($part, 0, 1);
        $rest = mb_substr($part, 1);

        // Deliberate inner capitals after a capital ("McDonald") are kept; ALL CAPS and random caps are not
        if ($first !== mb_strtolower($first) && $rest !== mb_strtoupper($rest) && preg_match('/\p{Lu}/u', $rest)) {
            return $part;
        }

        return mb_strtoupper($first) . mb_strtolower($rest);
    }
}
