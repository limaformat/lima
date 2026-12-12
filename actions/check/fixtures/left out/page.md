---
title: Café
étiquettes: [[1]]
---
# An error in a directory whose name has a space

Lima does not read a collection inside a flow collection. The action gets the path of this directory as one line of
its input `exclude`, and leaves the file out: checked, it would fail the step.
