---
title: Café
étiquettes: [café, "𝄞", 1.10]
"𝄞 clé": True
---
# Warnings behind characters that are not ASCII

Lima reads `1.10` as the number 1.1, and `True` as a string. Before each, its line has `é`, which is two bytes of
UTF-8, and `𝄞`, which is four bytes and two code units of UTF-16. So the column of each warning tells how a column
is counted: in characters, in code units or in bytes.
