Budget: 160 hydraulic simulations per run, seeds [0, 1, 2]. Manual baseline: J_w 0.7368, mean S 0.591, min zone S 0.137, F -0.506.

| Method | F(x) mean ± sd | J_w (mean) | Mean S (mean) | Min zone S (mean) | Time (s, mean) |
|---|---|---|---|---|---|
| physics-heuristic+local-search | 0.221 ± 0.014 | 0.905 | 0.767 | 0.587 | 10.9 |
| bayesian-optimization (GP-EI) | 0.552 ± 0.042 | 0.934 | 0.791 | 0.615 | 14.1 |
| nsga-ii (J_w, mean S) | 0.139 ± 0.023 | 0.904 | 0.761 | 0.457 | 10.4 |
