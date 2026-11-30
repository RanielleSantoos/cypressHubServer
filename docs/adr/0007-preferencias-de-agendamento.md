# ADR 0007 · Preferências de execução e entrega

O agendamento guarda um navegador e uma lista de canais de entrega independentes. A API valida os valores e rejeita canais repetidos. O banco atribui Chrome e nenhum canal aos agendamentos existentes e às solicitações que omitem os campos.

A interface Angular registra e exibe as preferências pela API REST. O executor futuro poderá ler os valores para selecionar o navegador e encaminhar o relatório aos destinos escolhidos. A disponibilidade do navegador e a configuração dos canais serão verificadas quando houver execução e entrega.
