---
title: Café
étiquettes: [café, "𝄞", [1]]
---
# An error behind characters that are not ASCII

Lima does not read a collection inside a flow collection. Before the inner `[`, the line has `é` twice, which is two
bytes of UTF-8, and `𝄞`, which is four bytes and two code units of UTF-16. So the column of the error tells how a
column is counted: in characters, in code units or in bytes.
