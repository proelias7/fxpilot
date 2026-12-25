ALTER TABLE `loja` ADD COLUMN `preco` INT NOT NULL DEFAULT 10;
UPDATE `contas` SET `saldo` = 0;
INSERT INTO `contas` (`nome`, `saldo`) VALUES ('Intruso', 1);
DELETE FROM `loja`;
