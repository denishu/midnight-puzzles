# Dictionaries

This directory contains word lists and semantic vectors for the puzzle games:

- `semantic-vectors.json` - Pre-computed word embeddings for Semantle
- `five-letter-words.json` - Valid 5-letter words for Duotrigordle
- `word-rankings.json` - Semantic similarity rankings for Semantle

## Semantle word classes

`semantle-wordclass.bin` holds one byte per word in `vocab-840b.txt`:
0 = not in the dictionary (valid guess, never ranked), 1 = common word,
2 = proper noun (ranked, but never used as a hint). Built by
`scripts/semantle/build-wordclass.ts` from the English Speller Database
(SCOWL), size 80, US/UK/CA/AU spellings.

SCOWL / ESDB notice, as its licence requires:

> Copyright 2000-2026 by Kevin Atkinson
>
> Permission to use, copy, modify, distribute, and sell any part of the English
> Speller Database (ESDB, previously known as SCOWLv2), or word lists created
> from it, is hereby granted without fee, provided that the above copyright
> notice appears in all copies and that both the above copyright notice and
> this notice appear in supporting documentation. Kevin Atkinson makes no
> representations about the suitability of this database for any purpose. It
> is provided "as is" without express or implied warranty.
>
> Data from the Corpus of Contemporary American English (COCA) was also used.
> Data from COCA is used in such a way that a separate COCA license is not
> required as long as this notice is preserved. More information on COCA is
> available at https://www.english-corpora.org/.

More information: https://wordlist.aspell.net
