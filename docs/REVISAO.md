# Revisão do Zima Video

[Comparação visual em sete telas](previa/README.md)

## Desempenho e qualidade

| Área | Mudança | Limite |
| --- | --- | --- |
| Arquivos do aplicativo | O servidor compartilha a leitura e a compactação gzip entre pedidos simultâneos. Uma atualização substitui a versão anterior no cache. | Ainda há custo de CPU na primeira solicitação. O JSON da API continua com gzip síncrono. |
| Detecção | O ajudante filtra as âncoras antes de calcular caixas e pontos faciais. | A inferência ONNX permanece igual. |
| Agrupamento | Um índice por quadro identifica as trilhas incompatíveis. Cada união atualiza apenas as médias afetadas. | A busca do maior valor continua percorrendo uma matriz quadrática. |
| Identificação | O servidor calcula a semelhança com o centro uma vez e interrompe a comparação negativa ao confirmar a penalidade. | Modelos, limiares, margem entre pessoas parecidas e decisões manuais foram preservados. |
| Compressão | O ajudante mantém um arquivo de teste por vez e reaproveita os trechos originais se o teste na GPU falhar. A CPU mede novamente. | A troca após falha da codificação completa ainda exige nova extração. |
| VMAF | Se faltar algum trecho ou ele for pequeno demais, o Ajudante avisa e comprime com o ajuste padrão do nível escolhido, sem atribuir nota. O mesmo ajuste vale sem libvmaf. | A meta VMAF fica sem confirmação nesses casos. Relatórios inválidos continuam sendo rejeitados. No NAS a nota não é medida. |

## Evidência e limites

Foram comparados os grupos e suas relações de coexistência com a versão anterior em 101 cenários sintéticos. Os resultados coincidiram. Em três execuções com 400 trilhas de 512 dimensões e uma thread OpenBLAS, o agrupamento passou de 198–211 ms para 16–18 ms. A comparação do detector usou saídas simuladas com 0, 1, 10 e 60 candidatos por escala. As caixas, notas e pontos coincidiram.

Em CPU, com FFmpeg 9.0.2, vídeo sintético de três segundos a 320 × 180, alvo 95 e GOP 240, a busca mediu 95,40 em H.264, 95,18 em HEVC e 97,93 em AV1. Em AV1 a economia estimada ficou abaixo dos 10% padrão. O resultado apoia manter a decisão por vídeo. A nota vem dos trechos de teste, com ajustes rápidos. O arquivo final pode ter outra nota. VMAF não garante ausência de perdas, especialmente em HDR.

Para avaliar precisão real é necessário um conjunto consentido e rotulado com vídeos separados para referência e avaliação. Medir falsos positivos, rostos não reconhecidos e correções por cem sugestões antes de alterar os limiares. Para compressão, comparar saídas finais, inclusive cenas escuras, movimento, grão, arquivos verticais, legendas e múltiplas faixas de áudio. Não houve teste em GPU Windows ou NAS físico.

## Interface ainda em revisão

- Biblioteca, busca, menus e submenus precisam de validação com textos longos, zoom, tema claro e telas estreitas em dispositivos reais.
- Em Pessoas, preservar as opções de corrigir, ignorar e confirmar sugestões. Separar sugestões pendentes de ações em lote em uma próxima demonstração.
- No compressor, diferenciar estimativa de tamanho, nota medida em amostras e resultado final. A opção de forçar a compressão pode aceitar qualidade abaixo do alvo.
- Em administração, lixeira e edição em lote, conferir o destino e a quantidade de itens antes de confirmar. Validar a volta pelo teclado e o foco após fechar cada diálogo.
- Em tags e pessoas A–Z, medir o custo de reconstrução da lista a cada tecla com acervos grandes. Na galeria e na tela dividida, verificar memória e decodificadores após alternar entre arquivos.
- Player, fila, atalhos, gestos e reprodução contínua ficam fora da mudança visual. As telas sem demonstração ainda aguardam revisão interativa.

## Testes de regressão

Execute `npm test` na raiz. Com as dependências do ajudante instaladas, execute `PYTHONPATH=worker python -m unittest discover -s test` no Linux. Os testes do ajudante usam dados em memória e uma pasta temporária.
