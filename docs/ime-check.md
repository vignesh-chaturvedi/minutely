# Japanese input, checked by hand

The automated tests use Chromium's own composition commands. They have no candidate window, and they
cannot run in Safari. So this list is checked by hand with the Japanese input method of macOS.

## Results

| Browser | Version | macOS | Date | Passed |
| --- | --- | --- | --- | --- |
| Chrome | | | | not done yet |
| Safari | | | | not done yet |

## Set up

1. In System Settings, open Keyboard, then Text Input, then Edit, and add "Japanese - Romaji".
2. Run `pnpm dev`, open http://localhost:3000 in the browser to check, and create a sample transcript.
3. In a second terminal, run `pnpm ime:partner` with the link of that transcript. 田中 joins, and edits the
   paragraph that starts with ありがとうございます, about every five seconds: types, splits it, joins it and deletes.
4. Click at the end of that paragraph, after 始められそうですか。 Everything below happens there.

While you have a conversion open, 田中's edits must not show up. Right after it ends, they must.

## Steps

| | Do this | It passes when |
| --- | --- | --- |
| 1 | Type `kaigi`, press Space, then Enter | 会議 is there once, and Enter did not split the paragraph |
| 2 | Type `kaigi`, press Space twice, and wait ten seconds with the candidates open. Then press Enter | The underline and the candidates stayed the whole time, and only the chosen word is left |
| 3 | Type `kaigi`, press Space twice, and pick another candidate with the arrow keys and Enter | Only that candidate is there |
| 4 | Type `kaigino`, press Backspace twice, type `gi`, press Space, then Enter | 会議 is there once |
| 5 | Type `kaigi`, press Space, then Escape until the underline is gone | Nothing is left of it |
| 6 | Type `kyounokaiginoshiryouwookurimasu`, press Space, then Enter | The whole sentence is there once, in the right order |
| 7 | Type `kaigi`, then click into another paragraph | かいぎ is there once |
| 8 | Press Enter for a new paragraph, type `shiryou` there, press Space, then Enter | 資料 is there once, in the new paragraph |
| 9 | Press Command-Z until 資料 is gone | Only your own text disappears, never 田中's |
| 10 | In the field 表示名, type `suzuki`, press Space, then Enter. Press Enter again | The first Enter keeps you in the field, and the second one leaves it |

At the end, open the same link in another window. Both windows must show the same text.
